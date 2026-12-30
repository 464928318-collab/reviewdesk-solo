(() => {
  'use strict';

  const formats = {
    chunks: 'zhuge-chunk-sha256-v1',
    local: 'zhuge-media-v2',
    edge: 'sha256-edge-256k-name-size-v1',
  };
  const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
  const MAX_NOTES = 5000;
  const MAX_IMAGE_CHARS = 16 * 1024 * 1024;
  const statuses = new Map([['open', '待修改'], ['partial', '部分完成'], ['done', '已修改']]);
  const decisions = new Map([['approved', '导演已通过'], ['returned', '需返修'], ['pending', '待复审']]);
  const fingerprints = new WeakMap();
  const $ = id => document.getElementById(id);

  function limited(value, size) {
    return typeof value === 'string' ? value.trim().slice(0, size) : '';
  }

  function sanitizeVideo(value) {
    if (!value || typeof value !== 'object') return null;
    const name = limited(value.name, 400);
    if (!name) return null;
    const fingerprintMethod = Object.values(formats).includes(value.fingerprintMethod) ? value.fingerprintMethod : null;
    const fingerprint = fingerprintMethod && typeof value.fingerprint === 'string' && /^[0-9a-f]{64}$/i.test(value.fingerprint) ? value.fingerprint.toLowerCase() : null;
    return {
      name,
      versionId: limited(value.versionId, 100),
      versionNumber: Number.isSafeInteger(value.versionNumber) && value.versionNumber > 0 ? value.versionNumber : null,
      size: Number.isSafeInteger(value.size) && value.size > 0 ? value.size : null,
      duration: Number.isFinite(value.duration) && value.duration > 0 ? value.duration : null,
      fingerprint,
      fingerprintMethod,
    };
  }

  function sanitizeImage(value) {
    if (typeof value !== 'string' || value.length > MAX_IMAGE_CHARS) return null;
    const match = /^data:image\/(jpeg|png|webp|gif);base64,/i.exec(value);
    if (!match) return null;
    const encoded = value.slice(match[0].length);
    if (!encoded || encoded.length % 4 || /[^a-z0-9+/]/i.test(encoded.replace(/={1,2}$/, ''))) return null;
    // Never pass links, SVG, HTML, or data labelled as an image with a different signature to the viewer.
    const prefix = atob(encoded.slice(0, 16));
    const valid = {
      jpeg: prefix.startsWith('\xff\xd8\xff'),
      png: prefix.startsWith('\x89PNG\r\n\x1a\n'),
      gif: prefix.startsWith('GIF87a') || prefix.startsWith('GIF89a'),
      webp: prefix.startsWith('RIFF') && prefix.slice(8, 12) === 'WEBP',
    };
    if (!valid[match[1].toLowerCase()]) return null;
    return value;
  }

  async function readPackage(file) {
    if (file.size > MAX_HISTORY_BYTES) throw Error('旧版意见文件超过 64 MB，请重新导出。');
    let value;
    try { value = JSON.parse(await file.text()); }
    catch { throw Error('文件无法读取，请选择「导出意见」生成的 JSON 文件。'); }
    const standalone = value?.format === 'offline-video-review';
    if ((!standalone && value?.format !== 'offline-review-history') || value.version !== 1 || !Array.isArray(value.notes)) {
      throw Error('文件格式不受支持，请选择「导出意见」生成的 JSON 或旧版意见包。');
    }
    if (value.notes.length > MAX_NOTES) throw Error('旧版意见超过 5000 条，请拆分后导入。');
    const video = sanitizeVideo(value.video);
    // A standalone export describes the reviewed (old) video only. It never identifies the current video.
    const target = standalone ? null : sanitizeVideo(value.target);
    let omittedImages = Number.isSafeInteger(value.omittedImages) && value.omittedImages > 0 && value.omittedImages <= value.notes.length ? value.omittedImages : 0;
    if (!video || (video.versionId && video.versionId === target?.versionId) ||
        (video.versionNumber && target?.versionNumber && video.versionNumber >= target.versionNumber)) {
      throw Error('文件里的新旧版信息有误，请重新导出意见。');
    }

    const notes = value.notes.map((entry, index) => {
      const start = entry?.start;
      const end = entry?.end ?? null;
      if (!Number.isFinite(start) || start < 0 || start > 86400 ||
          (end !== null && (!Number.isFinite(end) || end < start || end > 86400)) ||
          (video.duration && (end ?? start) > video.duration + 0.2)) {
        throw Error('第 ' + (index + 1) + ' 条旧版意见的时间码有误。');
      }
      const text = limited(entry.text, 30000);
      const image = sanitizeImage(entry.annotatedImage);
      const decision = standalone && decisions.has(entry.decision) ? entry.decision : '';
      if (!image && entry.annotatedImage) omittedImages++;
      return {
        references: (Array.isArray(entry.references) ? entry.references.slice(0,4) : [])
          .map(file=>({name:limited(file?.name,160),src:sanitizeImage(file?.src)})).filter(file=>file.src),
        category: limited(entry.category,30),
        start, end, text: text || (image || entry.references?.length ? '' : '这条意见的截图未包含在导出文件中。'), image,
        id: (limited(entry.id, 100) || 'history-note') + ':' + index,
        author: limited(entry.author, 100),
        status: limited(entry.status, 40),
        decision,
        reason: decision === 'returned' ? limited(entry.reason, 500) : '',
      };
    }).sort((a, b) => a.start - b.start);
    const date = typeof value.exportedAt === 'string' ? Date.parse(value.exportedAt) : NaN;
    return { video, target, standalone, notes, omittedImages, exportedAt: Number.isFinite(date) ? new Date(date).toISOString() : null };
  }

  const sampleSize = 256 * 1024;
  const chunkSize = 8 * 1024 * 1024;
  const digest = bytes => crypto.subtle.digest('SHA-256', bytes);
  const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');

  async function fileDigest(file, method, signal, recordedName) {
    signal.throwIfAborted();
    if (method === formats.chunks) {
      const count = Math.ceil(file.size / chunkSize);
      const digests = new Uint8Array(count * 32);
      for (let index = 0; index < count; index++) {
        signal.throwIfAborted();
        const bytes = await file.slice(index * chunkSize, (index + 1) * chunkSize).arrayBuffer();
        digests.set(new Uint8Array(await digest(bytes)), index * 32);
      }
      return hex(await digest(digests));
    }
    const sample = Math.min(file.size, sampleSize);
    const last = file.size - sample;
    const offsets = method === formats.local ? [0, Math.floor(last / 2), last] : [0, last];
    const descriptor = method === formats.local ? formats.local + '|' + file.size : recordedName + '|' + file.size;
    const ending = new TextEncoder().encode(descriptor);
    const bytes = new Uint8Array(sample * offsets.length + ending.length);
    const segments = await Promise.all(offsets.map(offset => file.slice(offset, offset + sample).arrayBuffer()));
    segments.forEach((part, index) => bytes.set(new Uint8Array(part), index * sample));
    bytes.set(ending, sample * offsets.length);
    signal.throwIfAborted();
    return hex(await digest(bytes));
  }

  async function checkFile(file, expected, signal) {
    if (expected?.size && file.size !== expected.size) return 'different';
    if (!expected?.fingerprint || !globalThis.crypto?.subtle) return 'unknown';
    let cache = fingerprints.get(file);
    if (!cache) {
      cache = new Map();
      fingerprints.set(file, cache);
    }
    // Offline exports include the original name in the digest. Reuse that name when checking a renamed copy.
    const key = expected.fingerprintMethod === formats.edge ? formats.edge + ':' + expected.name : expected.fingerprintMethod;
    if (!cache.has(key)) {
      cache.set(key, await fileDigest(file, expected.fingerprintMethod, signal, expected.name));
    }
    signal.throwIfAborted();
    return cache.get(key) === expected.fingerprint ? 'match' : 'different';
  }

  function create({ video, current, persist, seek, time, noteTime, clock, toast, viewImage, identifyFile }) {
    const mail = $('history-input');
    const picker = $('compare-file');
    const compareButton = $('compare-open');
    const openHistory = $('history-notes-tab');
    const openCurrent = $('current-notes-tab');
    const importButton = $('history-import');
    const panel = $('history-panel');
    const old = $('old-video');
    const follow = $('compare-follow');

    let media = null;
    let oldFile = null;
    let oldUrl = '';
    let oldIdentity = null;
    let oldFrames = null;
    let oldReady = false;
    let inspection = null;
    let verification = null;
    let result = null;
    let matching = false;
    let autoplay = null;
    let selectedNote = null;
    let status = '';
    let statusWarning = false;

    function element(tag, classname, text) {
      const node = document.createElement(tag);
      node.className = classname;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function versionLabel(info, fallback) {
      return info?.versionNumber ? 'V' + info.versionNumber : fallback;
    }

    function updateSourceControls() {
      const enabled = Boolean(media);
      compareButton.disabled = !enabled;
      openHistory.disabled = !enabled;
      compareButton.setAttribute('aria-expanded', String(Boolean(oldFile)));
    }

    function renderCompare() {
      const shown = Boolean(oldFile);
      $('video-pair').classList.toggle('comparing', shown);
      $('current-view-label').hidden = $('old-view').hidden = $('compare-tools').hidden = !shown;
      const history = current()?.history;
      $('current-view-label').textContent = '新版' + (history?.target?.versionNumber ? ' · ' + versionLabel(history.target) : '');
      const title = versionLabel(history?.video, '旧版') + (oldFile ? ' · ' + oldFile.name : '');
      $('old-title').textContent = title;
      $('old-title').title = title;
      $('compare-anchor').disabled = !oldReady || follow.checked || !oldIdentity;
      $('old-step').hidden = !oldReady || follow.checked;
      old.controls = oldReady && !follow.checked;
      compareButton.lastChild.textContent = shown ? '更换旧版' : '对比旧版';
      updateSourceControls();
    }

    function sayCompare(message, warning = false) {
      const node = $('compare-message');
      if (message !== node.textContent) node.textContent = message;
      node.classList.toggle('warning', warning);
    }

    function setCompareStatus(message, warning = false) {
      status = message;
      statusWarning = warning;
      sayCompare(message, warning);
    }

    function updateClock() {
      const clockLabel = $('compare-clock');
      clockLabel.firstElementChild.textContent = oldReady ? '新版 ' + time(clock()) + ' / ' : '';
      clockLabel.lastElementChild.textContent = oldReady ? '旧版 ' + time(old.currentTime) : '';
    }

    function setTab(history) {
      panel.hidden = !history;
      panel.closest('.notes-panel').classList.toggle('history-mode', history);
      openHistory.setAttribute('aria-pressed', String(history));
      openCurrent.setAttribute('aria-pressed', String(!history));
    }

    function renderHistory() {
      const container = $('history-list');
      const history = current()?.history;
      const notes = history?.notes ?? [];
      const tag = history ? versionLabel(history.video, '旧版') : '';
      let summary = history ? tag + ' · ' + history.video.name + ' · ' + notes.length + ' 条意见' : '';
      if (history?.exportedAt) {
        summary += ' · 导出于 ' + new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(history.exportedAt));
      }
      if (history?.omittedImages) summary += ' · ' + history.omittedImages + ' 张截图不可用';
      $('history-details').textContent = summary;
      importButton.querySelector('span').textContent = history ? '更换旧版意见文件' : '导入旧版意见';
      if (!notes.length) {
        const empty = element('div', 'notes-empty');
        empty.append(element('strong', '', history ? '这次导出没有旧版意见' : '还没有导入旧版意见'));
        if (!history) empty.append(element('small', '', '打开旧片时点「导出意见 → JSON 意见包」，再在这里选择导出的文件。历史意见仅供参考，不改动本版意见。'));
        container.replaceChildren(empty);
        return;
      }
      const fragment = document.createDocumentFragment();
      for (const note of notes) {
        const card = element('article', 'note-card history-card');
        card.dataset.id = note.id;
        card.classList.toggle('selected', note.id === selectedNote?.id);
        const head = element('div', 'note-card-head');
        const jump = element('button', 'note-time', noteTime(note));
        jump.type = 'button';
        jump.title = '跳到旧版画面并查找新版对应位置';
        jump.addEventListener('click', () => jumpToHistory(note));
        const metadata = element('div', 'history-card-meta');
        if (note.category) metadata.append(element('span','tag',note.category));
        if (note.author) metadata.append(element('span', '', note.author));
        const verdict = note.decision === 'pending' && note.status !== 'done' ? '' : decisions.get(note.decision);
        const label = verdict || statuses.get(note.status) || note.status;
        if (label) {
          const done = verdict ? note.decision === 'approved' : note.status === 'done';
          metadata.append(element('span', 'history-card-status' + (done ? ' done' : ''), label));
        }
        head.append(jump, metadata);
        card.append(head);
        if (note.text) card.append(element('p', '', note.text));
        if (note.decision === 'returned' && note.reason) {
          const explanation = element('div', 'reason-copy');
          explanation.append(element('b', '', '返修说明'), element('span', '', note.reason));
          card.append(explanation);
        }
        if (note.image) {
          const thumbnail = element('button', 'image-preview');
          thumbnail.type = 'button';
          thumbnail.setAttribute('aria-label', '查看旧版标注截图');
          const image = new Image();
          image.loading = 'lazy';
          image.alt = '旧版标注截图';
          image.src = note.image;
          thumbnail.append(image);
          thumbnail.addEventListener('click', () => viewImage(note.image));
          card.append(thumbnail);
        }
        for(const ref of note.references||[]) {
          const button=element('button','image-preview'); button.type='button';button.title='查看参考图';
          const img=new Image();img.src=ref.src;img.alt='参考图';img.loading='lazy';button.append(img);
          button.addEventListener('click',()=>viewImage(ref.src));card.append(button);
        }
        fragment.append(card);
      }
      container.replaceChildren(fragment);
    }

    function closeCompare() {
      inspection?.abort();
      inspection = null;
      old.pause();
      old.removeAttribute('src');
      old.load();
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      oldFile = oldIdentity = oldFrames = result = null;
      oldUrl = '';
      oldReady = matching = false;
      follow.checked = true;
      renderCompare();
      updateClock();
      setCompareStatus('');
    }

    function sourceChanged() {
      verification?.abort();
      verification = null;
      compareButton.removeAttribute('aria-busy');
      importButton.removeAttribute('aria-busy');
      importButton.disabled = false;
      selectedNote = media = null;
      closeCompare();
      setTab(false);
      renderHistory();
    }

    function sourceReady(file, url) {
      media = { file, url };
      updateSourceControls();
      renderHistory();
    }

    function confirmVersion(verificationResult, expected, chosen, role) {
      if (verificationResult === 'match') return true;
      const label = expected ? versionLabel(expected, role) + ' · ' + expected.name : role;
      const reason = verificationResult === 'different' ? '文件指纹或大小与导出记录不同。' : '无法用文件指纹核验。';
      return window.confirm(reason + '\n导出记录：' + label + '\n本机视频：' + chosen.name + '\n确认这就是对应的视频版本？');
    }

    async function verifyOld(file, history, signal) {
      const answer = await checkFile(file, history.video, signal);
      signal.throwIfAborted();
      if (history.standalone && answer === 'different') {
        throw Error('旧片和意见文件不匹配，请选择「' + history.video.name + '」或对应的意见文件。');
      }
      return confirmVersion(answer, history.video, file, '旧版');
    }

    function beginVerification() {
      verification?.abort();
      compareButton.removeAttribute('aria-busy');
      importButton.removeAttribute('aria-busy');
      importButton.disabled = false;
      verification = new AbortController();
      return verification;
    }

    async function addHistory(file) {
      if (!file || !media) return;
      const record = current();
      const controller = beginVerification();
      const { signal } = controller;
      importButton.disabled = true;
      importButton.setAttribute('aria-busy', 'true');
      $('history-details').textContent = '正在读取并核对版本…';
      try {
        const history = await readPackage(file);
        signal.throwIfAborted();
        if (history.target) {
          const verificationResult = await checkFile(media.file, history.target, signal);
          signal.throwIfAborted();
          if (!confirmVersion(verificationResult, history.target, media.file, '新版')) return;
        }
        if (oldFile) {
          const existingOld = oldFile;
          if (!await verifyOld(existingOld, history, signal) || existingOld !== oldFile) return;
        }
        signal.throwIfAborted();
        if (record !== current()) return;
        record.history = history;
        selectedNote = null;
        setTab(true);
        renderCompare();
        void persist(record).then(saved => {
          if (current() === record && record.history === history) toast(saved ? '已导入 ' + history.notes.length + ' 条历史意见，仅供参考。' : '已导入，本次刷新后需要重新选择意见文件。', !saved);
        });
      } catch (error) {
        if (!signal.aborted) toast(error.message || '导入旧版意见失败。', true);
      } finally {
        if (controller === verification) {
          importButton.disabled = false;
          importButton.removeAttribute('aria-busy');
          renderHistory();
        }
      }
    }

    async function addOld(file) {
      if (!file || !media) return;
      const controller = beginVerification();
      const { signal } = controller;
      compareButton.setAttribute('aria-busy', 'true');
      const history = current()?.history;
      try {
        if (history?.video) {
          $('compare-open').title = '正在核对旧版视频';
          if (!await verifyOld(file, history, signal)) return;
        }
        const identity = await identifyFile(file);
        // Short, near-static clips can lack enough distinct frames for visual matching.
        // For small files only, a byte-identical renamed copy can follow directly.
        if (file.size === media?.file.size && file.size <= 4 * 1024 * 1024) {
          const [left, right] = await Promise.all([media.file.arrayBuffer(), file.arrayBuffer()]);
          const other = new Uint8Array(right);
          identity.identicalCopy = new Uint8Array(left).every((value, i) => value === other[i]);
        }
        signal.throwIfAborted();
        closeCompare();
        oldFile = file;
        oldIdentity = identity;
        old.muted = true;
        oldUrl = URL.createObjectURL(file);
        old.src = oldUrl;
        renderCompare();
        setCompareStatus('正在读取旧版视频…');
        OfflineFrames.inspect(file).then(index => {
          if (oldFile === file) oldFrames = index;
        });
      } catch (error) {
        if (!signal.aborted) toast(error.message || '无法打开旧版视频。', true);
      } finally {
        if (controller === verification) {
          compareButton.removeAttribute('aria-busy');
          compareButton.title = '选择本机保存的旧版视频';
          importButton.disabled = false;
          importButton.removeAttribute('aria-busy');
          renderHistory();
        }
      }
    }

    function readyState() {
      return result ?? { regions: [], currentDuration: video.duration, oldDuration: old.duration };
    }

    function points() {
      return current()?.compareAnchors?.[oldIdentity?.key] ?? [];
    }

    function sideMap(value, direction) {
      return OfflineAlignment.map(readyState(), value, direction, points());
    }

    function seekOld(seconds, exact = false) {
      let value = Math.max(0, Math.min(seconds, old.duration));
      if (exact && oldFrames && value < old.duration) {
        const index = OfflineFrames.frameAt(oldFrames.times, value + 0.0001);
        const start = oldFrames.times[index];
        const end = oldFrames.times[index + 1] ?? old.duration;
        value = start + Math.min(0.004, Math.max(0, (end - start) / 4));
      }
      if (Math.abs(old.currentTime - value) > 0.002) old.currentTime = value;
      updateClock();
    }

    function sync() {
      if (!oldReady) return;
      if (!follow.checked) {
        updateClock();
        return;
      }
      const mapping = sideMap(clock(), 'currentToOld');
      if (!mapping) {
        old.pause();
        sayCompare(matching ? status : (statusWarning ? status : '当前位置未找到对应画面。可关闭跟随，手动记录对应位置。'), !matching);
        updateClock();
        return;
      }
      sayCompare(mapping.source === 'manual' ? '正在使用手动对应位置' : status, statusWarning);
      const idealRate = Math.max(0.25, Math.min(4, video.playbackRate * mapping.rate));
      if (Math.abs(old.playbackRate - idealRate) > 0.015) old.playbackRate = idealRate;
      if (Math.abs(old.currentTime - mapping.time) > (video.paused ? 0.016 : 0.18)) seekOld(mapping.time, video.paused);
      if (video.paused || video.ended) old.pause();
      else if (old.paused && !autoplay) {
        autoplay = old.play().catch(() => {}).finally(() => { autoplay = null; });
      }
      updateClock();
    }

    function loadedOld() {
      if (!oldFile || oldReady || !Number.isFinite(old.duration) || old.duration <= 0) return;
      oldReady = true;
      renderCompare();
      inspection?.abort();
      const controller = new AbortController();
      inspection = controller;
      matching = true;
      const isSameFile = oldFile.size <= 4 * 1024 * 1024 ? oldIdentity?.identicalCopy :
        oldIdentity?.fingerprint && oldIdentity.fingerprint === current()?.media.fingerprint;
      const requested = selectedNote;
      if (requested) {
        video.pause();
        seekOld(requested.start, true);
      }
      OfflineAlignment.analyze({
        currentUrl: media.url,
        oldUrl: isSameFile ? media.url : oldUrl,
        currentDuration: video.duration,
        oldDuration: old.duration,
        signal: controller.signal,
        onProgress: ({ phase, percent }) => {
          if (controller.signal.aborted || phase === 'complete') return;
          setCompareStatus((phase === 'refining' ? '正在细调画面对齐' : '正在本机匹配画面') + ' ' + percent + '%');
        },
      }).then(analysis => {
        if (controller.signal.aborted) return;
        matching = false;
        result = analysis;
        setCompareStatus(analysis.regions.length ? '画面匹配完成' : '这两个文件暂未找到可靠的对应镜头。可手动记录对应位置。', !analysis.regions.length);
        if (requested && requested === selectedNote && follow.checked) jumpToHistory(requested, true);
        sync();
      }).catch(() => {
        if (controller.signal.aborted) return;
        matching = false;
        setCompareStatus('自动对齐未完成。可关闭跟随并手动记录对应位置。', true);
        sync();
      });
    }

    function jumpToHistory(note, deferred = false) {
      selectedNote = note;
      for (const card of $('history-list').children) card.classList.toggle('selected', card.dataset.id === note.id);
      if (!oldReady) {
        if (!deferred) toast('选择这条意见对应的旧版视频后即可定位。');
        return;
      }
      video.pause();
      old.pause();
      seekOld(note.start, true);
      const mapped = sideMap(note.start, 'oldToCurrent');
      if (mapped) {
        seek(mapped.time, true);
        return;
      }
      follow.checked = false;
      renderCompare();
      if (!deferred) toast(matching ? '已定位旧版。画面匹配完成后，再点一次意见即可尝试跳转新版。' : '已定位旧版。新版对应画面未确认，可手动定位。', true);
    }

    function stepOld(direction) {
      if (!oldReady || follow.checked) return;
      const position = old.currentTime;
      old.pause();
      if (!oldFrames) {
        seekOld(position + direction / 25);
        return;
      }
      const frames = oldFrames.times;
      const index = Math.max(0, Math.min(frames.length - 1, OfflineFrames.frameAt(frames, position + 0.0001) + direction));
      seekOld(frames[index], true);
    }

    function addAnchor() {
      const record = current();
      if (!oldReady || follow.checked || !oldIdentity || !record) return;
      video.pause();
      old.pause();
      const key = oldIdentity.key;
      const time = clock();
      const oldTime = old.currentTime;
      const kept = points().filter(point => Math.abs(point.time - time) > 0.04 && Math.abs(point.old - oldTime) > 0.04);
      if (kept.length >= 100) return toast('这组版本已记录 100 个对应位置。', true);
      record.compareAnchors = { ...record.compareAnchors, [key]: [...kept, { time, old: oldTime }] };
      void persist(record);
      toast('已记录两版的对应位置。');
      setCompareStatus('已记录 ' + (kept.length + 1) + ' 组对应位置');
    }

    openCurrent.addEventListener('click', () => setTab(false));
    openHistory.addEventListener('click', () => setTab(true));
    importButton.addEventListener('click', () => mail.click());
    mail.addEventListener('change', () => {
      const file = mail.files[0];
      mail.value = '';
      void addHistory(file);
    });
    compareButton.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
      const file = picker.files[0];
      picker.value = '';
      void addOld(file);
    });
    $('compare-close').addEventListener('click', closeCompare);
    follow.addEventListener('change', () => {
      renderCompare();
      if (follow.checked) sync();
      else {
        old.pause();
        sayCompare('分别定位相同画面后，点击「记录对应位置」。');
      }
    });
    $('compare-anchor').addEventListener('click', addAnchor);
    $('old-frame-back').addEventListener('click', () => stepOld(-1));
    $('old-frame-next').addEventListener('click', () => stepOld(1));
    old.addEventListener('loadeddata', loadedOld);
    old.addEventListener('timeupdate', updateClock);
    old.addEventListener('error', () => {
      if (!oldFile) return;
      closeCompare();
      toast('无法读取这份旧版视频，请检查视频格式。', true);
    });
    for (const event of ['timeupdate', 'seeking', 'seeked', 'play', 'pause', 'ended', 'ratechange']) video.addEventListener(event, sync);

    return { sourceChanged, sourceReady, showCurrent: () => setTab(false) };
  }

  window.OfflineHistory = { create, readPackage };
})();
