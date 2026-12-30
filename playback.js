(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(value, hi));
  const levelKey = 'reviewdesk-solo-preview-volume-v1';
  let browsing = false;

  // Keep the original level from pointerdown when a drag ends at zero.
  function volumeController(video, storage) {
    try {
      const saved = JSON.parse(storage?.getItem(levelKey));
      if (Number.isInteger(saved?.level) && saved.level > 0 && saved.level <= 100 && typeof saved.muted === 'boolean') {
        video.volume = saved.level / 100;
        video.muted = saved.muted;
      }
    } catch { /* Local settings are optional. */ }
    const percent = () => video.muted ? 0 : Math.round(video.volume * 100);
    function set(value, initial = video.volume, commit = true) {
      if (!Number.isFinite(value)) return;
      const level = clamp(Math.round(value), 0, 100);
      if (!level) video.muted = true;
      video.volume = level ? level / 100 : initial || 1;
      if (level) video.muted = false;
      if (commit) {
        try {
          storage?.setItem(levelKey, JSON.stringify({ level: Math.round(video.volume * 100), muted: video.muted }));
        } catch { /* Preserve the current volume even without storage. */ }
      }
    }
    return { percent, set, toggle: () => set(percent() ? 0 : Math.round(video.volume * 100) || 100) };
  }

  function anchoredPanel(trigger, region, video, focusTarget) {
    const anchor = document.createElement('div');
    anchor.className = 'pb-anchor';
    trigger.before(anchor);
    anchor.append(trigger, region);
    region.classList.add('pb-popover');
    region.hidden = true;
    trigger.setAttribute('aria-controls', region.id);
    trigger.setAttribute('aria-expanded', 'false');
    const close = () => {
      region.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
    };
    function position() {
      if (region.hidden) return;
      const bounds = trigger.closest('.player-panel').getBoundingClientRect();
      const rect = trigger.getBoundingClientRect();
      region.style.maxHeight = '';
      const width = region.offsetWidth;
      const x = clamp(rect.left + (rect.width - width) / 2, bounds.left + 7, bounds.right - width - 7);
      region.style.left = (x - rect.left) + 'px';
      const above = rect.top - bounds.top;
      const below = bounds.bottom - rect.bottom;
      region.classList.toggle('pb-down', above < region.scrollHeight + 16 && below > above);
      region.style.maxHeight = Math.max(42, Math.max(above, below) - 16) + 'px';
    }
    trigger.addEventListener('click', event => {
      if (!region.hidden) return close();
      region.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      position();
      if (!event.detail) focusTarget()?.focus({ preventScroll: true });
    });
    const outside = event => {
      if (!region.hidden && !anchor.contains(event.target)) close();
    };
    for (const event of ['pointerdown', 'focusin']) document.addEventListener(event, outside, true);
    document.addEventListener('keydown', event => {
      if (region.hidden || event.key !== 'Escape') return;
      event.preventDefault();
      close();
      trigger.focus({ preventScroll: true });
    }, true);
    video.addEventListener('emptied', close);
    new ResizeObserver(position).observe(trigger.closest('.player-panel'));
    return close;
  }

  function mountVolume(video) {
    let storage;
    try { storage = window.localStorage; } catch {}
    const controls = volumeController(video, storage);
    const trigger = $('mute');
    const panel = document.createElement('div');
    panel.id = 'volume-popover';
    panel.setAttribute('role','group');
    panel.setAttribute('aria-label','预览音量');
    panel.innerHTML = '<button type="button" class="quiet icon-button" id="volume-mute"></button>' +
      '<input type="range" min="0" max="100" step="1" id="preview-volume" aria-label="音量">' +
      '<output for="preview-volume" id="volume-value"></output>';
    anchoredPanel(trigger, panel, video, () => $('preview-volume'));
    const speaker = $('volume-mute'), slider = $('preview-volume');
    let initial;
    function paint() {
      const level = controls.percent(), symbol = level ? 'volume' : 'muted';
      for (const button of [trigger, speaker]) {
        if (button.dataset.sound !== symbol) {
          button.innerHTML = '<svg aria-hidden="true"><use href="#i-' + symbol + '"/></svg>';
          button.dataset.sound = symbol;
        }
      }
      trigger.title = '调节音量 · ' + (level ? level + '%' : '静音');
      trigger.setAttribute('aria-label', trigger.title);
      speaker.title = level ? '静音' : '恢复声音';
      speaker.setAttribute('aria-label', speaker.title);
      slider.value = String(level);
      slider.setAttribute('aria-valuetext', level + '%');
      slider.style.setProperty('--level', level + '%');
      $('volume-value').value = level + '%';
    }
    video.addEventListener('volumechange', paint);
    speaker.addEventListener('click', () => { controls.toggle(); paint(); });
    slider.addEventListener('pointerdown', () => { initial = video.volume; });
    slider.addEventListener('input', () => { controls.set(slider.valueAsNumber, initial, false); paint(); });
    slider.addEventListener('change', () => controls.set(slider.valueAsNumber, initial));
    for (const kind of ['pointerup','pointercancel']) {
      window.addEventListener(kind, () => {
        if (initial === undefined) return;
        controls.set(slider.valueAsNumber, initial);
        initial = undefined;
        slider.blur();
      }, true);
    }
    paint();
    const rate = $('rate');
    const selected = Number(rate.value);
    rate.replaceChildren(...Array.from({length:11}, (_, i) => {
      const value = 0.5 + i * .25;
      return new Option(value + '×', String(value), value === 1, value === selected);
    }));
    rate.addEventListener('change', () => rate.blur());
  }

  // Zoom relative to fitted size. Original size maps one source pixel to one CSS pixel.
  function geometry(width, height, vw, vh, mode) {
    if (![width, height, vw, vh].every(x => Number.isFinite(x) && x > 0)) return { scale:1, limitX:0, limitY:0 };
    if (mode === '1') return { scale:1, limitX:0, limitY:0 };
    const fit = Math.min(width / vw, height / vh);
    const scale = mode === 'native' ? 1 / fit : Number(mode);
    return { scale, limitX:Math.max(0,(vw * fit * scale - width)/2), limitY:Math.max(0,(vh * fit * scale - height)/2) };
  }

  function mountMagnifier(video) {
    const screen = $('screen'), pair = $('video-pair');
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'picture-fit';
    button.className = 'quiet';
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8V4h5m8 0h5v4M3 16v4h5m8 0h5v-4"/><rect x="7" y="8" width="10" height="8" rx="1"/></svg><span></span>';
    $('fullscreen').before(button);
    const choices = [['1','适应'],['native','原大'],['1.5','150%'],['2','200%'],['3','300%'],['4','400%']];
    const panel = document.createElement('div');
    panel.id = 'picture-sizes';
    panel.setAttribute('role','group');
    panel.setAttribute('aria-label','画面缩放');
    panel.innerHTML = choices.map(([key, label]) =>
      '<button type="button" class="quiet" data-size="' + key + '">' + label + '</button>').join('');
    const close = anchoredPanel(button, panel, video, () => panel.querySelector('[aria-pressed="true"]'));
    let mode = '1', x = 0, y = 0, moving, dragged = false;
    let bounds = geometry(0,0,0,0,mode);
    function redraw() {
      x = clamp(x, -bounds.limitX, bounds.limitX);
      y = clamp(y, -bounds.limitY, bounds.limitY);
      video.style.transform = bounds.scale === 1 ? '' :
        'translate(' + x + 'px,' + y + 'px) scale(' + bounds.scale + ')';
    }
    function render() {
      const comparing = pair.classList.contains('comparing');
      button.disabled = comparing || video.hidden || !video.videoWidth;
      if (button.disabled) close();
      const choice = button.disabled ? '1' : mode;
      bounds = geometry(screen.clientWidth, screen.clientHeight, video.videoWidth, video.videoHeight, choice);
      const label = choices.find(([key]) => key === choice)[1];
      button.lastElementChild.textContent = label;
      button.title = comparing ? '对比时两侧画面自动适应' : '画面缩放 · ' + label;
      button.setAttribute('aria-label', button.title);
      for (const option of panel.children) option.setAttribute('aria-pressed', String(option.dataset.size === choice));
      screen.classList.toggle('pb-pan', Boolean(bounds.limitX || bounds.limitY));
      button.classList.toggle('pb-custom', choice !== '1');
      redraw();
    }
    panel.addEventListener('click', event => {
      const option = event.target.closest('button[data-size]');
      if (!option) return;
      mode = option.dataset.size;
      x = y = 0;
      render();
      close();
      button.focus({preventScroll:true});
    });
    new ResizeObserver(render).observe(screen);
    const observer = new MutationObserver(render);
    observer.observe(pair, { attributes:true, attributeFilter:['class'] });
    observer.observe(video, { attributes:true, attributeFilter:['hidden'] });
    for (const kind of ['loadedmetadata','resize','emptied','error']) video.addEventListener(kind, () => {
      if (kind === 'emptied' || kind === 'loadedmetadata') { mode = '1'; x = y = 0; }
      render();
    });
    video.addEventListener('pointerdown', event => {
      dragged = false;
      if (event.button !== 0 || !screen.classList.contains('pb-pan')) return;
      moving = { id:event.pointerId, left:event.clientX, top:event.clientY, x, y };
      video.setPointerCapture(event.pointerId);
    });
    video.addEventListener('pointermove', event => {
      if (moving?.id !== event.pointerId) return;
      const dx = event.clientX - moving.left, dy = event.clientY - moving.top;
      if (!dragged && Math.hypot(dx,dy) < 4) return;
      dragged = true;
      x = moving.x + dx;
      y = moving.y + dy;
      redraw();
    });
    video.addEventListener('lostpointercapture', () => { moving = undefined; });
    video.addEventListener('click', event => {
      if (dragged && event.detail) {
        dragged = false;
        event.stopImmediatePropagation();
        event.preventDefault();
      }
    }, true);
    render();
  }

  // Decode only the local object URL in a muted, separate player. Never seek the main video.
  function mountHover(video, timelineSeek, getTimeline) {
    const timeline = timelineSeek.parentElement;
    const preview = document.createElement('div');
    preview.id = 'scrub-preview';
    preview.setAttribute('aria-hidden','true');
    preview.hidden = true;
    preview.innerHTML = '<canvas width="320" height="180"></canvas><span>正在取帧</span><code></code>';
    timeline.append(preview);
    const [canvas, message, label] = preview.children;
    const context = canvas.getContext('2d');
    const cache = new Map();
    let decoder, target, queued, requested, releaseTimer, watchdog;
    function clear() {
      preview.hidden = true;
      target = undefined;
      if (queued !== undefined) cancelAnimationFrame(queued);
      queued = undefined;
      clearTimeout(releaseTimer);
      if (decoder) releaseTimer = setTimeout(release, 6000);
    }
    function release() {
      clearTimeout(watchdog);
      const previous = decoder;
      decoder = requested = undefined;
      if (previous) {
        previous.removeAttribute('src');
        previous.load();
      }
    }
    function reset() { clear(); release(); cache.clear(); }
    function render() {
      if (preview.hidden) return;
      const image = cache.get(target);
      canvas.style.visibility = image ? 'visible' : 'hidden';
      message.hidden = Boolean(image);
      if (image) context.drawImage(image,0,0);
    }
    function schedule() {
      if (preview.hidden || cache.has(target) || requested !== undefined || queued !== undefined) return;
      queued = requestAnimationFrame(decode);
    }
    function paint(sample) {
      if (sample !== decoder || requested === undefined || sample.seeking || sample.readyState < 2 ||
          sample.currentSrc !== video.currentSrc || !sample.videoWidth) return;
      clearTimeout(watchdog);
      const frame = document.createElement('canvas');
      frame.width = canvas.width;
      frame.height = canvas.height;
      const ratio = Math.min(frame.width/sample.videoWidth, frame.height/sample.videoHeight);
      const w = sample.videoWidth * ratio, h = sample.videoHeight * ratio;
      const ctx = frame.getContext('2d');
      ctx.fillStyle = '#0f1414';
      ctx.fillRect(0,0,frame.width,frame.height);
      ctx.drawImage(sample,(frame.width-w)/2,(frame.height-h)/2,w,h);
      cache.set(requested,frame);
      if (cache.size > 28) cache.delete(cache.keys().next().value);
      requested = undefined;
      render();
      schedule();
    }
    function failed() {
      release();
      message.textContent = '此处暂无预览';
    }
    function decode() {
      queued = undefined;
      if (preview.hidden || requested !== undefined || cache.has(target) || !video.currentSrc.startsWith('blob:')) return;
      if (!decoder) {
        const sample = decoder = document.createElement('video');
        sample.muted = true;
        sample.playsInline = true;
        sample.preload = 'metadata';
        sample.addEventListener('loadedmetadata', () => { if (decoder === sample) schedule(); });
        for (const type of ['loadeddata','seeked']) sample.addEventListener(type, () => paint(sample));
        sample.addEventListener('error', () => { if (sample === decoder) failed(); });
        sample.src = video.currentSrc;
        watchdog = setTimeout(failed, 6000);
      }
      if (decoder.readyState < 1 || !Number.isFinite(decoder.duration)) return;
      clearTimeout(watchdog);
      requested = target;
      const time = clamp(target + .0005, 0, decoder.duration - .001);
      watchdog = setTimeout(failed, 6000);
      if (decoder.readyState >= 2 && Math.abs(decoder.currentTime-time) < .0001) paint(decoder);
      else decoder.currentTime = time;
    }
    timeline.addEventListener('pointermove', event => {
      if (event.buttons || event.pointerType === 'touch' || video.hidden || video.readyState < 2 ||
          !video.currentSrc.startsWith('blob:') || event.target.closest('button')) return clear();
      const rect = timelineSeek.getBoundingClientRect();
      if (!rect.width) return clear();
      const x = clamp(event.clientX - rect.left,0,rect.width);
      const {start,span} = getTimeline();
      target = Math.round((start + x/rect.width * span)*1000)/1000;
      clearTimeout(releaseTimer);
      message.textContent = '正在取帧';
      preview.hidden = false;
      label.textContent = stamp(target);
      preview.style.left = clamp(x - preview.offsetWidth/2,0,rect.width - preview.offsetWidth) + 'px';
      render();
      schedule();
    });
    for (const kind of ['pointerdown','pointercancel','pointerleave']) timeline.addEventListener(kind, clear);
    for (const kind of ['loadstart','emptied','error']) video.addEventListener(kind, reset);
    window.addEventListener('blur', clear);
    return clear;
  }

  function stamp(seconds) {
    const ms = Math.round(seconds * 1000);
    const pad = n => String(n).padStart(2,'0');
    const hours = Math.floor(ms / 3600000);
    return (hours ? pad(hours) + ':' : '') + pad(Math.floor(ms/60000) % 60) + ':' +
      pad(Math.floor(ms/1000) % 60) + '.' + String(ms % 1000).padStart(3,'0');
  }
  function wheelWindow({duration, start, span}, x, width, dx, dy, shift) {
    if (!duration || !span || width <= 0) return { start, span };
    const scroll = shift || Math.abs(dx) > Math.abs(dy);
    if (scroll) {
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      return { start: clamp(start + delta * span / width, 0, duration - span), span };
    }
    const next = clamp(span * 2 ** (clamp(dy,-240,240)/180), Math.min(duration,1), duration);
    const ratio = clamp(x/width,0,1);
    return { start: clamp(start + ratio * (span - next),0,duration - next), span:next };
  }

  function mountTimeline({video, timelineSeek, getTimeline, setTimelineWindow}) {
    const clearPreview = mountHover(video,timelineSeek,getTimeline);
    const panel = timelineSeek.closest('.timeline-panel');
    const controls = panel.querySelector('.timeline-view-controls');
    const reset = document.createElement('button');
    reset.id = 'timeline-fit';
    reset.type = 'button';
    reset.title = '恢复全片时间线';
    timelineSeek.setAttribute('aria-description','滚轮缩放时间线，横向滚动或按住 Shift 滚动平移。');
    reset.setAttribute('aria-label',reset.title);
    reset.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5v14M21 5v14M6 12h12M9 9l-3 3 3 3m6-6 3 3-3 3"/></svg><span>全片</span>';
    controls.prepend(reset);
    const playhead = $('playhead');
    function sync() {
      const { duration, start, span, playheadTime } = getTimeline();
      const zoom = span ? duration/span : 1;
      reset.disabled = !duration || span >= duration || video.hidden;
      reset.lastElementChild.textContent = reset.disabled ? '全片' : Number(zoom.toFixed(1)) + '× · 全片';
      if (!span) return;
      const ratio = (playheadTime-start)/span;
      playhead.classList.toggle('pb-outside', ratio < 0 || ratio > 1);
      const offset = clamp(ratio,0,1)*100 + '%';
      playhead.style.left = offset;
      $('progress').style.width = offset;
    }
    function follow() {
      browsing = false;
      playhead.classList.remove('pb-outside');
    }
    reset.addEventListener('click', () => {
      follow();
      setTimelineWindow(0, getTimeline().duration);
      sync();
    });
    for (const name of ['seeking','play','emptied','loadstart']) video.addEventListener(name,follow);
    for (const name of ['loadeddata','loadedmetadata','emptied','error']) video.addEventListener(name,sync);
    new MutationObserver(() => { clearPreview(); sync(); }).observe($('ruler'), {childList:true});
    timelineSeek.addEventListener('pointerdown',follow,true);
    panel.addEventListener('wheel', event => {
      if (event.defaultPrevented || event.metaKey || video.hidden || event.target.closest('.timeline-view-controls')) return;
      const rect = timelineSeek.getBoundingClientRect(), state = getTimeline();
      if (!state.duration || !rect.width) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.width : 1;
      const next = wheelWindow(state,event.clientX - rect.left,rect.width,event.deltaX * unit,event.deltaY * unit,event.shiftKey);
      event.preventDefault();
      if (next.start === state.start && next.span === state.span) return;
      clearPreview();
      if (!video.paused) video.pause();
      browsing = next.span < state.duration;
      setTimelineWindow(next.start,next.span);
      sync();
    }, {passive:false});
    sync();
  }

  function mount(params) {
    mountVolume(params.video);
    mountMagnifier(params.video);
    mountTimeline(params);
  }
  window.OfflinePlayback = {mount, isBrowsing:() => browsing, volumeController, geometry, wheelWindow, stamp};
})();
