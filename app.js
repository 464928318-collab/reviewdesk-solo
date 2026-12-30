(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const video = $('video');
  const workspace = $('workspace');
  const list = $('notes-list');
  const composer = $('composer');
  const noteText = $('note-text');
  const timelineSeek = $('timeline-seek');
  const notesPanel = $('notes-panel');
  const notesToggle = $('notes-toggle');
  const compactLayout = window.matchMedia('(max-width: 880px)');
  const savedRecords = new Map();
  const positionPrefix = 'offline-review-position-v1:';
  const fpsFallback = 25;

  let active = null;
  let remembered = null;
  let reviewReady = false;
  let mediaUrl = '';
  let loadSequence = 0;
  let frameIndex = null;
  let playheadTime = 0;
  let duration = 0;
  let selected = null;
  let draft = null;
  let rangeStart = null;
  let rangeElement = null;
  let pendingDelete = null;
  let storageWarning = false;
  let lastPositionAt = 0;
  let toastTimer;
  let databasePromise;
  let demoFile;
  let currentFile;
  let dragDepth = 0;
  let notesOpen = false;
  let timelineWindow = OfflineTimeline.createTimelineWindow({ duration: 0 });
  let markerEntries = [];
  let markerById = new Map();
  let cardById = new Map();
  let paintedSelection = null;
  let followIndex = null;
  let followFrom = null;
  let followFrame = null;
  let noteStops = [];

  function create(tag, classes, text) {
    const element = document.createElement(tag);
    if (classes) element.className = classes;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function visual(name) {
    const namespace = 'http://www.w3.org/2000/svg';
    const graphic = document.createElementNS(namespace, 'svg');
    const glyph = document.createElementNS(namespace, 'use');
    graphic.setAttribute('aria-hidden', 'true');
    glyph.setAttribute('href', '#i-' + name);
    graphic.append(glyph);
    return graphic;
  }

  function iconButton(name, label, trailingClass = '') {
    const button = create('button', 'icon-button quiet ' + trailingClass);
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(visual(name));
    return button;
  }

  function toast(message, warning = false, reveal = false) {
    const notice = $('toast');
    clearTimeout(toastTimer);
    notice.textContent = message;
    notice.classList.toggle('warning', warning);
    notice.hidden = false;
    if (reveal && window.soloReview?.reveal) {
      const locate = create('button','text-button','在访达中显示');
      locate.type = 'button';
      locate.onclick = () => { void window.soloReview.reveal();notice.hidden=true; };
      notice.append(locate);
    }
    toastTimer = setTimeout(() => { notice.hidden = true; }, reveal ? 9000 : warning ? 5500 : 2900);
  }

  function showStorageWarning() {
    if (storageWarning) return;
    storageWarning = true;
    const status = $('storage-status');
    status.replaceChildren(create('span'), '保存受限，请导出意见');
    status.classList.add('warning');
  }

  function openDatabase() {
    databasePromise ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('reviewdesk-solo-v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('review');
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          databasePromise = undefined;
        };
        resolve(db);
      };
      request.onerror = request.onblocked = () => reject(request.error);
    }).catch(() => {
      showStorageWarning();
      return null;
    });
    return databasePromise;
  }

  async function fromDatabase(key) {
    const db = await openDatabase();
    if (!db) return null;
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('review').objectStore('review').get(key);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
    } catch {
      showStorageWarning();
      return null;
    }
  }

  async function persist(record, updateRecent = false) {
    if (!record) return false;
    savedRecords.set(record.key, record);
    const db = await openDatabase();
    if (!db) return false;
    const write = value => {
      const transaction = db.transaction('review', 'readwrite');
      const store = transaction.objectStore('review');
      store.put(value, value.key);
      if (updateRecent && !value.media.demo) store.put(value.key, 'recent');
      return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
      });
    };
    try {
      return await write(record);
    } catch {
      if (record.handle) {
        try { return await write({ ...record, handle: null }); } catch {}
      }
      showStorageWarning();
      return false;
    }
  }

  function checkPosition(key, fallback) {
    try {
      const stored = localStorage.getItem(positionPrefix + key);
      if (stored !== null && Number.isFinite(Number(stored))) return Number(stored);
    } catch {}
    return fallback || 0;
  }

  function savePosition(force = false) {
    if (!active || !reviewReady) return;
    const now = Date.now();
    if (!force && now - lastPositionAt < 900) return;
    lastPositionAt = now;
    active.position = playheadTime;
    try { localStorage.setItem(positionPrefix + active.key, String(playheadTime)); }
    catch { void persist(active); }
  }

  function formatTime(seconds, milliseconds = true) {
    const total = Math.round(Math.max(0, seconds) * 1000);
    const hours = Math.floor(total / 3600000);
    const minutes = String(Math.floor(total / 60000) % 60).padStart(2, '0');
    const secs = String(Math.floor(total / 1000) % 60).padStart(2, '0');
    const ms = String(total % 1000).padStart(3, '0');
    return (hours ? String(hours).padStart(2, '0') + ':' : '') + minutes + ':' + secs + (milliseconds ? '.' + ms : '');
  }

  function noteTime(note) {
    return formatTime(note.start) + (note.end === null ? '' : ' – ' + formatTime(note.end));
  }

  function displayBytes(bytes) {
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
    if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
    return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  }

  function frameNumber(time) {
    if (frameIndex) return OfflineFrames.frameAt(frameIndex.times, time + 0.00005);
    return Math.max(0, Math.floor(time * fpsFallback + 0.001));
  }

  function canonicalPosition(time) {
    return frameIndex ? Math.max(0, frameIndex.times[frameNumber(time)]) : time;
  }

  function clockTime() {
    return video.seeking ? playheadTime : video.currentTime;
  }

  function percent(time) {
    return timelineWindow.span ? Math.max(0, Math.min(100, 100 * (time - timelineWindow.start) / timelineWindow.span)) : 0;
  }

  function updateTimelineControls() {
    $('timeline-start').disabled = $('timeline-end').disabled = !reviewReady;
    $('timeline-zoom-out').disabled = !reviewReady || timelineWindow.span >= duration;
    $('timeline-zoom-in').disabled = !reviewReady || timelineWindow.span <= Math.min(1, duration);
  }

  function placeMarker(element, note) {
    const isRange = note.end !== null;
    const end = timelineWindow.start + timelineWindow.span;
    element.hidden = (isRange ? note.end : note.start) < timelineWindow.start || note.start > end;
    element.style.left = percent(note.start) + '%';
    if (isRange) element.style.width = (percent(note.end) - percent(note.start)) + '%';
  }

  function setTimelineWindow(start, span) {
    const next = OfflineTimeline.createTimelineWindow({ duration, start, span });
    if (next.start === timelineWindow.start && next.span === timelineWindow.span) return;
    timelineWindow = next;
    renderRuler();
    for (const { element, note } of markerEntries) placeMarker(element, note);
    updateTimelineControls();
  }

  function zoomTimeline(direction) {
    if (!reviewReady) return;
    const span = Math.min(duration, Math.max(Math.min(1, duration), timelineWindow.span * (direction > 0 ? 0.5 : 2)));
    if (span === timelineWindow.span) return;
    setTimelineWindow(playheadTime - span / 2, span);
    updateReadout();
  }

  function jumpVideoBoundary(end) {
    if (!reviewReady) return;
    video.pause();
    seek(end ? frameIndex?.times.at(-1) ?? Math.max(0, duration - 1 / fpsFallback) : 0, true);
  }

  function updateReadout() {
    if (!window.OfflinePlayback?.isBrowsing() && (playheadTime < timelineWindow.start || playheadTime > timelineWindow.start + timelineWindow.span)) {
      setTimelineWindow(playheadTime - timelineWindow.span / 2, timelineWindow.span);
    }
    const shownTime = video.paused ? canonicalPosition(playheadTime) : playheadTime;
    $('timecode').firstElementChild.textContent = formatTime(reviewReady ? shownTime : 0);
    $('timecode').lastElementChild.textContent = '/ ' + formatTime(duration, false);
    const frame = (frameNumber(playheadTime) + 1).toLocaleString();
    $('frame-label').textContent = !reviewReady ? '帧 —' : frameIndex
      ? '帧 ' + frame + ' / ' + frameIndex.times.length.toLocaleString()
      : '约第 ' + frame + ' 帧';
    const currentPercent = percent(playheadTime);
    $('playhead').style.left = currentPercent + '%';
    $('progress').style.width = currentPercent + '%';
    timelineSeek.setAttribute('aria-valuenow', playheadTime.toFixed(3));
    timelineSeek.setAttribute('aria-valuetext', formatTime(playheadTime));
    if (rangeElement && rangeStart !== null) {
      const start = Math.min(rangeStart, playheadTime);
      rangeElement.style.left = percent(start) + '%';
      rangeElement.style.width = (percent(Math.max(rangeStart, playheadTime)) - percent(start)) + '%';
    }
  }

  function renderRuler() {
    const ticks = Array.from({ length: 7 }, (_, index) => {
      const mark = timelineWindow.start + timelineWindow.span * index / 6;
      return create('span', '', formatTime(mark, timelineWindow.span > 0 && timelineWindow.span < 60).replace(/(\.\d)\d\d$/, '$1'));
    });
    $('ruler').replaceChildren(...ticks);
    timelineSeek.setAttribute('aria-valuemax', duration.toFixed(3));
  }

  function renderState() {
    const loaded = reviewReady;
    for (const id of ['prev-frame', 'play', 'next-frame', 'add-point', 'add-range', 'compact-point', 'compact-range', 'mute', 'rate', 'fullscreen']) {
      $(id).disabled = !loaded;
    }
    $('export').disabled = !loaded || !active.notes.length;
    $('prev-note').disabled = $('next-note').disabled = !loaded || !active.notes.length;
    updateTimelineControls();
    timelineSeek.setAttribute('aria-disabled', String(!loaded));
    video.hidden = !loaded;
    $('screen-empty').hidden = loaded;
    $('center-play').hidden = !loaded || !video.paused || Boolean(draft);
    $('play').replaceChildren(visual(video.paused ? 'play' : 'pause'));
    $('play').setAttribute('aria-label', video.paused ? '播放' : '暂停');
    $('demo-link').hidden = Boolean(active?.media.demo);
    if (loaded) {
      $('media-title').textContent = active.media.name;
      $('media-title').title = active.media.name;
      const { width, height, size, demo } = active.media;
      const fps = frameIndex?.fps;
      $('media-meta').textContent = [
        demo ? '示例视频' : '本地视频',
        formatTime(duration, false),
        width + ' × ' + height,
        displayBytes(size),
        fps ? Number(fps.toFixed(2)) + ' fps' : '帧率未知 · 估算步进',
      ].join('  ·  ');
      $('media-meta').title = $('media-meta').textContent;
    }
    updateReadout();
  }

  function drawMarker(note) {
    const element = create('button', 'timeline-mark' + (note.end !== null ? ' range' : ''));
    element.type = 'button';
    element.dataset.id = note.id;
    placeMarker(element, note);
    const label = noteTime(note) + ' ' + note.text.slice(0, 85);
    element.setAttribute('aria-label', label);
    element.title = label;
    element.classList.toggle('selected', note.id === selected);
    element.addEventListener('click', () => selectNote(note, true));
    return element;
  }

  function renderMarkers() {
    rangeElement = null;
    markerEntries = (active?.notes ?? []).map(note => ({ note, element: drawMarker(note) }));
    markerById = new Map(markerEntries.map(({ note, element }) => [note.id, element]));
    const marks = markerEntries.map(({ element }) => element);
    if (rangeStart !== null) {
      rangeElement = create('div', 'timeline-mark range draft-range');
      marks.unshift(rangeElement);
    }
    $('markers').replaceChildren(...marks);
    updateReadout();
  }

  function renderNotes(reveal = false) {
    const notes = active?.notes ?? [];
    followIndex = OfflineTimeline.createTimelineFollowIndex(notes);
    const stops = notes.flatMap(note => note.end === null ? [{ note, time: note.start }] :
      [{ note, time: note.start }, { note, time: note.end }]);
    noteStops = stops.sort((a, b) => a.time - b.time);
    cardById = new Map();
    paintedSelection = selected;
    $('note-count').textContent = $('compact-note-count').textContent = String(notes.length);
    if (!notes.length) {
      const empty = create('div', 'notes-empty');
      const icon = create('span', 'notes-empty-icon');
      icon.append(visual('note'));
      empty.append(icon, create('strong', '', '还没有审阅意见'));
      if (!draft) empty.append(create('small', '', '看到需要调整的画面时，点击「打点」。'));
      list.replaceChildren(empty);
    } else {
      const cards = notes.map((note,index) => {
        const card = create('article', 'note-card');
        card.dataset.id = note.id;
        card.classList.toggle('selected', note.id === selected);
        cardById.set(note.id, card);

        const head = create('div', 'note-card-head');
        const position = create('button', 'note-time' + (note.end === null ? '' : ' range'), noteTime(note));
        position.type = 'button';
        position.title = '跳到这条意见';
        position.addEventListener('click', () => selectNote(note));

        const actions = create('div', 'note-card-actions');
        const edit = iconButton('edit', '编辑意见');
        const remove = iconButton('trash', '删除意见', 'delete');
        edit.addEventListener('click', () => beginNote(note.start, note.end, note));
        remove.addEventListener('click', () => openDelete(note));
        actions.append(edit, remove);
        head.append(position, actions);

        const text = create('p', '', note.text);
        card.append(head, text);
        if (note.image) {
          const thumb = create('button', 'image-preview');
          thumb.type = 'button';
          thumb.setAttribute('aria-label', '查看标注截图');
          const img = create('img');
          img.alt = '标注截图';
          img.src = note.image;
          img.loading = 'lazy';
          thumb.append(img);
          thumb.addEventListener('click', () => {
            $('image-title').textContent = '标注截图';
            $('image-dialog-img').src = note.image;
            $('image-dialog').showModal();
          });
          card.append(thumb);
        }
        work.decorate(note,card,head,actions,index);
        return card;
      });
      list.replaceChildren(...cards);
    }
    work.updateFilters();
    work.syncFiles();
    if (reveal) revealSelection();
    renderMarkers();
    renderState();
  }

  function revealSelection() {
    if (notesPanel.hidden) return;
    const card = cardById.get(selected);
    if (!card) return;
    const viewport = list.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    if (rect.top < viewport.top) list.scrollTop -= viewport.top - rect.top + 7;
    if (rect.bottom > viewport.bottom) list.scrollTop += rect.bottom - viewport.bottom + 7;
  }

  function paintSelection(reveal) {
    if (paintedSelection !== selected) {
      cardById.get(paintedSelection)?.classList.remove('selected');
      markerById.get(paintedSelection)?.classList.remove('selected');
      cardById.get(selected)?.classList.add('selected');
      markerById.get(selected)?.classList.add('selected');
      paintedSelection = selected;
    }
    if (reveal) revealSelection();
  }

  function selectNote(note, reveal = false, time = note.start) {
    if (!reviewReady) return;
    selected = note.id;
    video.pause();
    seek(time, true);
    paintSelection(reveal);
  }

  function jumpNote(direction) {
    if (!reviewReady || !noteStops.length) return;
    let low = 0;
    let high = noteStops.length;
    const current = canonicalPosition(clockTime());
    const target = current + direction * 0.001;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (noteStops[middle].time < target) low = middle + 1;
      else high = middle;
    }
    const next = noteStops[direction > 0 ? low : low - 1];
    if (next) selectNote(next.note, true, next.time);
    else toast(direction > 0 ? '已经是最后一条意见。' : '已经是第一条意见。');
  }

  function followPlayback(time) {
    if (!reviewReady || video.seeking || draft) {
      followFrom = null;
      return;
    }
    const note = followFrom === null ? followIndex?.at(canonicalPosition(time)) : followIndex?.across(followFrom, time);
    followFrom = time;
    if (!note || selected === note.id) return;
    selected = note.id;
    paintSelection(true);
  }

  function schedulePlaybackFollow() {
    if (followFrame !== null || video.paused || !video.requestVideoFrameCallback) return;
    followFrame = video.requestVideoFrameCallback((_now, frame) => {
      followFrame = null;
      if (!video.paused) followPlayback(frame.mediaTime);
      schedulePlaybackFollow();
    });
  }

  function togglePlay() {
    if (!reviewReady) return;
    if (video.paused) {
      if (video.ended) seek(0);
      video.play().catch(() => toast('暂时无法播放这段视频。', true));
    } else {
      video.pause();
    }
  }

  function seek(time, frameTarget = false) {
    if (!reviewReady || !Number.isFinite(time)) return;
    const bounded = Math.min(duration, Math.max(0, time));
    followFrom = null;
    playheadTime = bounded;
    let target = bounded;
    if (frameTarget && frameIndex && bounded < duration) {
      const index = frameNumber(bounded);
      const next = frameIndex.times[index + 1] ?? duration;
      target = Math.min(duration, bounded + Math.min(0.004, Math.max(0, (next - bounded) / 4)));
    }
    if (Math.abs(video.currentTime - target) > 0.00004) video.currentTime = target;
    updateReadout();
    savePosition();
  }

  function stepFrame(direction) {
    if (!reviewReady) return;
    const time = clockTime();
    video.pause();
    let next;
    if (frameIndex) {
      const current = frameNumber(time);
      const index = Math.max(0, Math.min(frameIndex.times.length - 1, current + direction));
      next = frameIndex.times[index];
    } else {
      next = time + direction / fpsFallback;
    }
    seek(next, true);
  }

  function refreshRange() {
    const recording = rangeStart !== null;
    $('range-status').hidden = !recording;
    $('compact-cancel-range').hidden = !recording;
    $('range-label').textContent = $('compact-range-label').textContent = recording ? '结束片段' : '片段';
    for (const id of ['add-range', 'compact-range']) {
      $(id).classList.toggle('active', recording);
      $(id).setAttribute('aria-pressed', String(recording));
    }
    if (recording) $('range-status-text').textContent = '已记起点 ' + formatTime(rangeStart);
    renderMarkers();
  }

  function noteHasDraftChanges() {
    if (!draft) return false;
    const original = active.notes.find(note => note.id === draft.id);
    return noteText.value.trim() !== (original?.text ?? '') || draft.image !== (original?.image ?? null) ||
      $('note-category').value !== (original?.category || '') ||
      draft.references.length !== (original?.references?.length || 0) ||
      draft.references.some((file,i)=>file.src !== original?.references?.[i]?.src);
  }

  function replaceDraftAllowed() {
    return !noteHasDraftChanges() || window.confirm('这条意见还没保存。要舍弃本次编辑吗？');
  }

  function showDraftImage() {
    $('draft-image').hidden = !draft?.image;
    if (draft?.image) $('draft-thumbnail').src = draft.image;
    else $('draft-thumbnail').removeAttribute('src');
    $('capture-label').textContent = draft?.image ? '编辑截图' : '截图标注';
  }

  function beginNote(start, end = null, existing = null, allowed = false, resume = null) {
    if (!reviewReady || (!allowed && !replaceDraftAllowed())) return;
    if (compactLayout.matches) setNotesOpen(false);
    history.showCurrent();
    video.pause();
    clearTimeout(draftTimer);
    if(draft && active.unfinished) {
      delete active.unfinished;
      void persist(active);
    }
    draft = { id: existing?.id, start, end, image: existing?.image ?? null, resume,
      markup: existing?.markup ?? null, references: [...(existing?.references || [])] };
    $('note-category').value = existing?.category || '';
    $('draft-status').textContent = '';
    renderReferences();
    if (existing) selectNote(existing);
    composer.hidden = false;
    $('composer-time').textContent = noteTime(draft);
    $('composer-time').classList.toggle('range', end !== null);
    $('composer-title').textContent = existing ? '编辑意见' : '添加意见';
    noteText.value = existing?.text ?? '';
    showDraftImage();
    renderNotes();
    noteText.focus({ preventScroll: true });
  }

  function closeDraft(force = false, rerender = true, keepDraft = false) {
    if (!draft || (!force && !replaceDraftAllowed())) return false;
    clearTimeout(draftTimer);
    if (active?.unfinished && !keepDraft) {
      delete active.unfinished;
      void persist(active);
    }
    draft = null;
    composer.hidden = true;
    noteText.value = '';
    showDraftImage();
    if (rerender) renderNotes();
    return true;
  }

  function markPoint() {
    beginNote(canonicalPosition(clockTime()));
  }

  function markRange() {
    if (!reviewReady) return;
    const current = canonicalPosition(clockTime());
    if (rangeStart === null) {
      rangeStart = current;
      refreshRange();
      return;
    }
    if (Math.abs(current - rangeStart) < 0.001) {
      toast('先移动播放位置，再结束片段。', true);
      return;
    }
    if (!replaceDraftAllowed()) return;
    const start = Math.min(rangeStart, current);
    const end = Math.max(rangeStart, current);
    rangeStart = null;
    refreshRange();
    beginNote(start, end, null, true, end);
  }

  function saveNote(event) {
    event.preventDefault();
    if (!draft || !active) return;
    const text = noteText.value.trim();
    if (!text && !draft.image && !draft.references.length) {
      toast('请填写修改意见或添加标注截图。', true);
      noteText.focus();
      return;
    }
    const existing = active.notes.find(note => note.id === draft.id);
    const changed = !existing || noteHasDraftChanges();
    const now = new Date().toISOString();
    const note = {
      ...(!changed ? existing : {
        revision: globalThis.crypto?.randomUUID?.() || now + '-' + Math.random().toString(36).slice(2),
        decision:'pending', status:'open', reason:'',
      }),
      id: existing?.id ?? (globalThis.crypto?.randomUUID?.() || now + Math.random().toString(36).slice(2)),
      start: draft.start,
      end: draft.end,
      text,
      image: draft.image,
      markup: draft.markup,
      references: draft.references,
      category: $('note-category').value,
      createdAt: existing?.createdAt ?? now,
      updatedAt: changed ? now : existing.updatedAt,
    };
    const resumable = draft.resume;
    active.notes = [...active.notes.filter(item => item.id !== note.id), note].sort((a, b) => a.start - b.start || a.createdAt.localeCompare(b.createdAt));
    selected = note.id;
    delete active.unfinished;
    work.resetFilters();
    closeDraft(true, false);
    if (resumable !== null) seek(resumable, true);
    renderNotes(true);
    if (compactLayout.matches) {
      setNotesOpen(false);
      $('compact-point').focus({ preventScroll: true });
    } else {
      $('add-point').focus({ preventScroll: true });
    }
    void persist(active).then(saved => toast(saved ? '意见已保存。' : '意见已添加。请导出文件以保留。', !saved));
  }

  function openDelete(note) {
    pendingDelete = note.id;
    $('delete-dialog').showModal();
  }

  function confirmDelete() {
    if (!pendingDelete || !active) return;
    if (draft?.id === pendingDelete) closeDraft(true, false);
    active.notes = active.notes.filter(note => note.id !== pendingDelete);
    if (selected === pendingDelete) selected = null;
    pendingDelete = null;
    $('delete-dialog').close();
    renderNotes();
    void persist(active).then(saved => toast(saved ? '意见已删除。' : '本次已删除，本机保存受限。', !saved));
  }

  let draftTimer;
  let draftVersion = 0;
  function queueDraft() {
    const target = draft, record = active, version = ++draftVersion;
    if (!target) return;
    clearTimeout(draftTimer);
    $('draft-status').textContent = '正在保存草稿…';
    draftTimer = setTimeout(async () => {
      if (target !== draft || record !== active) return;
      if (noteHasDraftChanges()) record.unfinished = {...draft, text: noteText.value, category: $('note-category').value};
      else delete record.unfinished;
      const ok = await persist(record);
      if (target === draft && version === draftVersion)
        $('draft-status').textContent = ok ? (record.unfinished ? '草稿已保存' : '') : '草稿保存受限';
    },350);
  }
  function draftStored() {
    return !!active?.unfinished && ['草稿已保存','已恢复草稿'].includes($('draft-status').textContent);
  }
  function renderReferences() {
    $('references').replaceChildren(...draft.references.map((file,i)=>{
      const item = create('div','draft-image');
      const del = iconButton('close','移除参考图','remove-image');
      del.onclick = ()=>{ draft.references.splice(i,1);renderReferences();queueDraft(); };
      item.append(work.thumbnail(file,'参考图'),del);
      return item;
    }));
    $('add-reference').disabled = draft.references.length >= 4;
  }
  async function addReferences(files) {
    const target = draft;
    for (const file of files) {
      if (!target || target!==draft) return;
      if (target.references.length >= 4) return toast('每条意见最多添加 4 张参考图。',true);
      if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size>20000000) {
        toast('请选择 20 MB 以内的 PNG、JPEG 或 WebP 图片。',true);continue;
      }
      try {
        const image = await createImageBitmap(file);
        if (draft!==target || target.references.length>=4){image.close();return;}
        const c=create('canvas'), scale=Math.min(1,1600/Math.max(image.width,image.height));
        c.width=Math.max(1,Math.round(image.width*scale));c.height=Math.max(1,Math.round(image.height*scale));
        const ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);
        ctx.drawImage(image,0,0,c.width,c.height);image.close();
        target.references.push({name:file.name,src:c.toDataURL('image/jpeg',.91)});
        renderReferences();queueDraft();
      }catch{toast('图片读取失败，请重新选择。',true);}
    }
  }
  $('note-category').onchange=queueDraft;
  noteText.addEventListener('input',queueDraft);
  $('add-reference').onclick=()=>$('reference-input').click();
  $('reference-input').onchange=event=>{void addReferences([...event.target.files]);event.target.value='';};
  composer.addEventListener('paste',event=>{
    const files=[...event.clipboardData.files];
    if(files.length){event.preventDefault();void addReferences(files);}
  });
  function captureImage() {
    if (!draft) return;
    const targetDraft = draft;
    const previous = playheadTime;
    const move = !draft.image && Math.abs(previous - draft.start) > 0.0001;
    if (move) seek(draft.start, true);
    try {
      const opened = OfflineScreenshot.open({
        video,
        existing: draft.image,
        markup: draft.markup,
        onSave: (image,markup) => {
          if (draft !== targetDraft) return;
          draft.image = image;
          draft.markup = markup;
          showDraftImage();
          queueDraft();
        },
      });
      if (opened && move) {
        document.querySelector('.shot-editor[open]').addEventListener('close', () => {
          if (draft === targetDraft) seek(previous, true);
        }, { once: true });
      }
    } catch (error) {
      if (move) seek(previous, true);
      toast(error.message || '截图失败，请重试。', true);
    }
  }

  async function identifyFile(file) {
    const descriptor = file.name + '|' + file.size;
    if (!globalThis.crypto?.subtle) {
      return { key: 'file:' + descriptor + '|' + file.lastModified, fingerprint: null };
    }
    const windowSize = 256 * 1024;
    const [prefix, suffix] = await Promise.all([
      file.slice(0, windowSize).arrayBuffer(),
      file.slice(Math.max(0, file.size - windowSize)).arrayBuffer(),
    ]);
    const meta = new TextEncoder().encode(descriptor);
    const bytes = new Uint8Array(prefix.byteLength + suffix.byteLength + meta.byteLength);
    bytes.set(new Uint8Array(prefix));
    bytes.set(new Uint8Array(suffix), prefix.byteLength);
    bytes.set(meta, prefix.byteLength + suffix.byteLength);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const fingerprint = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    return { key: 'video:' + fingerprint, fingerprint };
  }

  function showEmpty(record, failure) {
    reviewReady = false;
    const resume = Boolean(record && !failure);
    $('media-title').textContent = record?.media.name ?? '离线审片';
    $('media-title').title = $('media-title').textContent;
    $('media-meta').textContent = resume
      ? '上次播放 ' + formatTime(checkPosition(record.key, record.position)) + ' · ' + record.notes.length + ' 条意见'
      : '拖入视频即可开始';
    $('screen-empty-title').textContent = resume ? '继续上次审阅' : (failure ? '无法播放此视频' : '打开本地视频');
    $('screen-empty-text').textContent = resume
      ? '打开同一个视频，即可恢复进度和意见。'
      : (failure ? '请尝试 H.264 编码的 MP4 或 WebM 视频。' : '将视频拖到这里，或从电脑中选择。');
    $('resume-video').textContent = resume ? '继续上次审阅' : '选择视频';
    renderState();
  }

  async function loadVideo(file, { demo = false, handle = null, autoplay = false } = {}) {
    if (!file) return;
    if (!file.size) return toast('视频文件为空。', true);
    const rehearsal = demo && director.practiceName === file.name;
    const sequence = ++loadSequence;
    $('open-video').setAttribute('aria-busy', 'true');
    let identity;
    try {
      identity = demo ? { key: rehearsal ? director.practiceKey : 'example-v1', fingerprint: null } : await identifyFile(file);
    } catch {
      if (sequence === loadSequence) {
        $('open-video').removeAttribute('aria-busy');
        toast('读取视频失败，请重新选择文件。', true);
      }
      return;
    }
    if (sequence !== loadSequence) return;
    if (active?.key === identity.key && reviewReady) {
      $('open-video').removeAttribute('aria-busy');
      work.syncFiles();
      return;
    }
    const previous = savedRecords.get(identity.key) || await fromDatabase(identity.key)
      || (rehearsal ? director.practiceRecord() : null);
    if (sequence !== loadSequence) return;
    if (!draftStored() && !replaceDraftAllowed()) {
      $('open-video').removeAttribute('aria-busy');
      return;
    }
    savePosition(true);
    closeDraft(true, false, draftStored());
    video.pause();
    reviewReady = false;
    active = {
      key: identity.key,
      media: {
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        fingerprint: identity.fingerprint,
        fingerprintMethod: identity.fingerprint ? 'sha256-edge-256k-name-size-v1' : null,
        demo,
      },
      notes: previous?.notes ?? [],
      unfinished: previous?.unfinished,
      history: previous?.history ?? null,
      compareAnchors: previous?.compareAnchors ?? {},
      position: checkPosition(identity.key, previous?.position),
      handle: handle ?? previous?.handle ?? null,
    };
    duration = 0;
    setTimelineWindow(0, 0);
    followFrom = null;
    playheadTime = 0;
    frameIndex = null;
    rangeStart = null;
    selected = null;
    $('video-pair').style.removeProperty('--media-aspect');
    lastPositionAt = 0;
    const oldUrl = mediaUrl;
    currentFile = file;
    continuePlaying = autoplay;
    history.sourceChanged();
    work.resetFilters();
    mediaUrl = URL.createObjectURL(file);
    video.src = mediaUrl;
    if (oldUrl) URL.revokeObjectURL(oldUrl);

    $('media-title').textContent = file.name;
    $('media-meta').textContent = '正在读取视频…';
    $('screen-empty-title').textContent = '正在读取视频…';
    $('screen-empty-text').textContent = file.name;
    refreshRange();
    renderRuler();
    renderNotes();

    OfflineFrames.inspect(file).then(index => {
      if (sequence !== loadSequence) return;
      frameIndex = index;
      if (reviewReady) {
        active.media.frameRate = frameIndex?.fps ?? null;
        renderState();
      }
    });
  }

  let continuePlaying = false;
  function mediaLoaded() {
    if (!active || !video.videoWidth || !Number.isFinite(video.duration) || video.duration <= 0 || reviewReady) return;
    $('open-video').removeAttribute('aria-busy');
    reviewReady = true;
    duration = video.duration;
    setTimelineWindow(0, duration);
    active.media.duration = duration;
    active.media.width = video.videoWidth;
    active.media.height = video.videoHeight;
    $('video-pair').style.setProperty('--media-aspect', String(video.videoWidth / video.videoHeight));
    active.media.frameRate = frameIndex?.fps ?? null;
    video.playbackRate = Number($('rate').value);
    if (!active.media.demo) remembered = active;
    if (active.position > 0) seek(Math.min(active.position, duration), false);
    else playheadTime = video.currentTime;
    renderRuler();
    renderNotes();
    history.sourceReady(currentFile, mediaUrl);
    void persist(active, true);
    if (active.unfinished) {
      const saved = active.unfinished;
      beginNote(saved.start,saved.end,saved,true,saved.resume);
      $('draft-status').textContent='已恢复草稿';
      seek(saved.start,true);
    } else if (continuePlaying) {
      seek(0,true);void video.play().catch(()=>{});
    } else if (active.position > 0) toast('已恢复到 ' + formatTime(active.position) + '。');
  }

  async function readHandle(handle, permissionRequest) {
    if (!handle?.getFile || !handle.queryPermission) return null;
    try {
      const settings = { mode: 'read' };
      const permission = permissionRequest && handle.requestPermission
        ? await handle.requestPermission(settings) : await handle.queryPermission(settings);
      return permission === 'granted' ? await handle.getFile() : null;
    } catch {
      return null;
    }
  }

  function chooseVideo() {
    $('file-input').click();
  }

  function resumeVideo() {
    chooseVideo();
  }

  function getDemoFile() {
    if (!demoFile) {
      const encoded = $('demo-video-data').textContent.trim();
      const decoded = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
      demoFile = new File([decoded], '山野之间 · 示例.mp4', { type: 'video/mp4', lastModified: 0 });
    }
    return demoFile;
  }
  function openDemo() {
    void loadVideo(getDemoFile(), { demo:true });
  }
  function openPractice() {
    const clip = new File([getDemoFile()], director.practiceName,{type:'video/mp4',lastModified:0});
    return loadVideo(clip,{demo:true});
  }

  function scrub(event) {
    const rect = timelineSeek.getBoundingClientRect();
    const position = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    seek(timelineWindow.start + position * timelineWindow.span);
  }

  function setPlaybackRate(notify = false) {
    const select = $('rate');
    video.playbackRate = Number(select.value);
    if (notify) toast('播放速度 ' + select.selectedOptions[0].textContent);
  }

  function stepRate(direction) {
    const select = $('rate');
    const next = Math.max(0, Math.min(select.options.length - 1, select.selectedIndex + direction));
    if (next === select.selectedIndex) return;
    select.selectedIndex = next;
    setPlaybackRate(true);
  }

  function updateShortcutHints() {
    const hints = [
      ['play', 'play', '播放或暂停'], ['center-play', 'play', '播放视频'],
      ['prev-frame', 'previous-frame', '上一帧'], ['next-frame', 'next-frame', '下一帧'],
      ['prev-note', 'previous-note', '上一条意见'], ['next-note', 'next-note', '下一条意见'],
      ['timeline-start', 'timeline-start', '跳到视频开头'], ['timeline-end', 'timeline-end', '跳到视频结尾'],
      ['timeline-zoom-in', 'timeline-zoom-in', '放大时间线'], ['timeline-zoom-out', 'timeline-zoom-out', '缩小时间线'],
      ['add-point', 'point', '在当前画面打点'], ['add-range', 'range', '开始或结束片段标记'],
      ['compact-point', 'point', '在当前画面打点'], ['compact-range', 'range', '开始或结束片段标记'],
      ['save-note', 'save-note', '保存意见'],
    ];
    for (const [id, action, label] of hints) $(id).title = OfflineShortcuts.hint(action, label);
    $('rate').title = OfflineShortcuts.hint('slower', '降低播放速度') + ' / ' + OfflineShortcuts.hint('faster', '提高播放速度');
    for (const [id, action] of [['add-point', 'point'], ['add-range', 'range']]) {
      const key = OfflineShortcuts.label(action);
      const badge = $(id).querySelector('kbd');
      badge.textContent = key;
      badge.hidden = key === '未设置';
    }
  }

  function setNotesOpen(open, focus = false) {
    notesOpen = open;
    notesPanel.hidden = compactLayout.matches && !open;
    notesToggle.setAttribute('aria-expanded', String(!notesPanel.hidden));
    if (focus && compactLayout.matches) (open ? $('notes-close') : notesToggle).focus({ preventScroll: true });
    if (open) revealSelection();
  }

  function enableNotesResizing() {
    const desk = $('desk');
    const divider = $('notes-divider');
    const key = 'offline-review-notes-width';
    let drag;
    const maxWidth = () => Math.max(290, Math.min(640, Math.floor(desk.clientWidth * .48)));
    const width = () => Math.round(notesPanel.getBoundingClientRect().width);
    const describe = () => {
      divider.setAttribute('aria-valuemin', '290');
      divider.setAttribute('aria-valuemax', String(maxWidth()));
      divider.setAttribute('aria-valuenow', String(width()));
    };
    const setWidth = value => {
      desk.style.setProperty('--notes-width', Math.max(290, Math.min(maxWidth(), Math.round(value))) + 'px');
      describe();
    };
    const saveWidth = value => {
      try { localStorage.setItem(key, value); } catch {}
    };
    try {
      const saved = Number(localStorage.getItem(key));
      if (Number.isFinite(saved) && saved >= 290 && saved <= 640) desk.style.setProperty('--notes-width', saved + 'px');
    } catch {}
    new ResizeObserver(describe).observe(desk);
    divider.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      drag = { id: event.pointerId, x: event.clientX, width: width() };
      divider.setPointerCapture(drag.id);
    });
    divider.addEventListener('pointermove', event => {
      if (drag?.id === event.pointerId) setWidth(drag.width + drag.x - event.clientX);
    });
    divider.addEventListener('lostpointercapture', () => {
      if (!drag) return;
      drag = null;
      saveWidth(width());
    });
    divider.addEventListener('dblclick', () => {
      desk.style.removeProperty('--notes-width');
      saveWidth('');
      describe();
    });
    divider.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const target = { ArrowLeft: width() + 24, ArrowRight: width() - 24, Home: 290, End: maxWidth() };
      setWidth(target[event.key]);
      saveWidth(width());
    });
  }

  // 0.2.0 sheets don't carry a media key. Walk saved records only for that
  // fallback and refuse to choose between multiple plausible sources.
  async function findSources(reply, practice) {
    const info=reply.video;
    const wanted = info.name.normalize();
    const byKey = async key => active?.key===key ? active : savedRecords.get(key) || await fromDatabase(key);
    if (!reply.legacy && info.isExample && info.name===practice.media.name)
      return [await byKey(practice.key) || practice];
    if (!reply.legacy && (info.isExample || info.fingerprint)) {
      const key=info.isExample ? 'example-v1' : 'video:'+info.fingerprint;
      const record=await byKey(key);
      return record ? [record] : [];
    }
    const candidates=new Map();
    function collect(value){
      const m=value?.media;
      if(m && m.name.normalize()===wanted && m.size===info.size && Math.abs(m.duration-info.duration)<=.001)
        candidates.set(value.key,value);
    }
    const db=await openDatabase();
    if(db) await new Promise((resolve,reject)=>{
      const cursor=db.transaction('review').objectStore('review').openCursor();
      cursor.onerror=()=>reject(new Error('本机审片记录暂时无法读取。'));
      cursor.onsuccess=()=>{
        if(!cursor.result) return resolve();
        collect(cursor.result.value);
        cursor.result.continue();
      };
    });
    for (const entry of savedRecords.values()) collect(entry);
    collect(active);
    return [...candidates.values()];
  }

  const work = OfflineWorkbench.mount({video, loadVideo, chooseVideo, openDemo,
    decorateReview:(...args)=>director.decorate(...args),
    active: () => active, current: () => currentFile, ready: () => reviewReady, pending: () => !!draft,
    renderNotes, persist, toast, iconButton, formatTime, noteTime, create, visual});
  const history = OfflineHistory.create({
    video, current: () => active, persist, seek, time: formatTime, noteTime, clock: clockTime, toast, identifyFile,
    viewImage: image => {
      $('image-title').textContent = '历史意见图片';
      $('image-dialog-img').src = image;
      $('image-dialog').showModal();
    },
  });
  const director = OfflineDirector.mount({
    video, active:()=>active, ready:()=>reviewReady, renderNotes, persist, toast, noteTime, create,
    findSources, getDemoFile, openPractice, formatTime,
    exportRecord: (record,scope) => work.openExport(record,scope),
    reveal: () => {
      history.showCurrent();
      work.resetFilters();
      if(compactLayout.matches)setNotesOpen(true);
    },
  });
  const openShortcutEditor = OfflineShortcuts.editDialog({ onSave: () => {
    updateShortcutHints();
    toast('快捷键已保存。');
  } });
  updateShortcutHints();
  setNotesOpen(false);
  compactLayout.addEventListener('change', () => setNotesOpen(notesOpen && !draft));
  notesToggle.addEventListener('click', () => setNotesOpen(!notesOpen, true));
  $('notes-close').addEventListener('click', () => setNotesOpen(false, true));
  enableNotesResizing();

  $('open-video').addEventListener('click', chooseVideo);
  const more = $('more-btn');
  const guide = $('manual-dialog');
  const frame = $('guide-frame');
  function setMore(open) {
    $('more-actions').hidden = !open;
    more.setAttribute('aria-expanded', String(open));
  }
  more.addEventListener('click', () => setMore($('more-actions').hidden));
  const dismiss = event => {
    if (!$('more-wrap').contains(event.target)) setMore(false);
  };
  document.addEventListener('pointerdown', dismiss);
  document.addEventListener('focusin', dismiss);
  $('menu-practice').addEventListener('click',()=>{setMore(false);void openPractice();});
  $('menu-demo').addEventListener('click', () => { setMore(false); openDemo(); });
  $('open-manual').addEventListener('click', () => {
    setMore(false);
    if (document.querySelector('dialog[open]')) return;
    video.pause();
    $('old-video').pause();
    if (!frame.hasAttribute('src')) frame.src = './manual.html';
    guide.showModal();
  });
  guide.addEventListener('close', () => more.focus({ preventScroll: true }));
  window.addEventListener('message', event => {
    if (guide.open && event.source === frame.contentWindow && event.data?.type === 'offline-manual-close') guide.close();
  });
  $('resume-video').addEventListener('click', resumeVideo);
  $('open-demo').addEventListener('click', openDemo);
  $('demo-link').addEventListener('click', openDemo);
  $('export').addEventListener('click', () => work.openExport());
  $('file-input').addEventListener('change', event => {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (files.length) work.addFiles(files);
  });

  for (const id of ['play', 'center-play', 'video']) $(id).addEventListener('click', togglePlay);
  $('prev-frame').addEventListener('click', () => stepFrame(-1));
  $('next-frame').addEventListener('click', () => stepFrame(1));
  $('prev-note').addEventListener('click', () => jumpNote(-1));
  $('next-note').addEventListener('click', () => jumpNote(1));
  $('timeline-start').addEventListener('click', () => jumpVideoBoundary(false));
  $('timeline-end').addEventListener('click', () => jumpVideoBoundary(true));
  $('timeline-zoom-in').addEventListener('click', () => zoomTimeline(1));
  $('timeline-zoom-out').addEventListener('click', () => zoomTimeline(-1));
  $('rate').addEventListener('change', () => setPlaybackRate());
  $('fullscreen').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await workspace.requestFullscreen();
    } catch {
      toast('暂时无法开启全屏。', true);
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const full = Boolean(document.fullscreenElement);
    $('fullscreen').replaceChildren(visual(full ? 'min' : 'max'));
    $('fullscreen').title = full ? '退出全屏' : '全屏';
    $('fullscreen').setAttribute('aria-label', $('fullscreen').title);
  });
  $('add-point').addEventListener('click', markPoint);
  $('add-range').addEventListener('click', markRange);
  $('compact-point').addEventListener('click', markPoint);
  $('compact-range').addEventListener('click', markRange);
  for (const id of ['cancel-range', 'compact-cancel-range']) $(id).addEventListener('click', () => {
    rangeStart = null;
    refreshRange();
  });
  $('close-composer').addEventListener('click', () => closeDraft());
  $('capture').addEventListener('click', captureImage);
  $('edit-draft-image').addEventListener('click', captureImage);
  $('remove-draft-image').addEventListener('click', () => {
    draft.image = draft.markup = null;
    showDraftImage();
    queueDraft();
  });
  $('delete-confirm').addEventListener('click', confirmDelete);
  $('keys').addEventListener('click', openShortcutEditor);
  for (const button of document.querySelectorAll('.app-dialog [data-close]')) {
    button.addEventListener('click', () => button.closest('dialog').close());
  }
  composer.addEventListener('submit', saveNote);

  timelineSeek.addEventListener('pointerdown', event => {
    if (!reviewReady || event.button !== 0) return;
    event.preventDefault();
    video.pause();
    timelineSeek.focus({ preventScroll: true });
    timelineSeek.setPointerCapture(event.pointerId);
    scrub(event);
  });
  timelineSeek.addEventListener('pointermove', event => {
    if (timelineSeek.hasPointerCapture(event.pointerId)) scrub(event);
  });
  timelineSeek.addEventListener('pointerup', event => {
    if (timelineSeek.hasPointerCapture(event.pointerId)) {
      scrub(event);
      savePosition(true);
    }
  });
  video.addEventListener('loadedmetadata', mediaLoaded);
  video.addEventListener('loadeddata', mediaLoaded);
  for (const event of ['play', 'pause', 'ended']) {
    video.addEventListener(event, () => {
      if (event === 'ended') followPlayback(video.currentTime);
      followFrom = null;
      if (event === 'play') schedulePlaybackFollow();
      else if (followFrame !== null) {
        video.cancelVideoFrameCallback?.(followFrame);
        followFrame = null;
      }
      if (event !== 'play') savePosition(true);
      renderState();
    });
  }
  for (const event of ['timeupdate', 'seeked']) {
    video.addEventListener(event, () => {
      if (!reviewReady || video.seeking) return;
      playheadTime = video.currentTime;
      if (event === 'seeked') followFrom = null;
      else if (!video.paused && !video.requestVideoFrameCallback) followPlayback(playheadTime);
      updateReadout();
      savePosition();
    });
  }
  video.addEventListener('error', () => {
    $('open-video').removeAttribute('aria-busy');
    showEmpty(active, true);
    active = null;
    history.sourceChanged();
    renderNotes();
    toast('无法读取或解码该视频。', true);
  });

  const hasFiles = event => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  window.addEventListener('dragenter', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    $('drag-overlay').hidden = false;
  });
  window.addEventListener('dragover', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', event => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('drag-overlay').hidden = true;
  });
  window.addEventListener('drop', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    $('drag-overlay').hidden = true;
    const files=[...event.dataTransfer.files];
    if ($('review-dialog').open && !document.querySelector('#reject-dialog[open],#export-dialog[open],#image-dialog[open]')) {
      if(files.length===1) director.reviewDrop(files[0]);
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    if(files.some(director.isReport)) {
      if(files.length!==1)return toast('请一次只拖入一个 HTML 进度副本。',true);
      void director.receive(files[0]);
    } else if(files.length)work.addFiles(files);
  });

  window.addEventListener('beforeunload', event => {
    savePosition(true);
    if (noteHasDraftChanges() && !draftStored()) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  window.addEventListener('pagehide', () => savePosition(true));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) savePosition(true);
  });
  const keyActions = {
    play: togglePlay,
    slower: () => stepRate(-1),
    faster: () => stepRate(1),
    'previous-frame': () => stepFrame(-1),
    'next-frame': () => stepFrame(1),
    'previous-note': () => jumpNote(-1),
    'next-note': () => jumpNote(1),
    'timeline-start': () => jumpVideoBoundary(false),
    'timeline-end': () => jumpVideoBoundary(true),
    'timeline-zoom-in': () => zoomTimeline(1),
    'timeline-zoom-out': () => zoomTimeline(-1),
    point: markPoint,
    range: markRange,
  };
  const repeatable = new Set(['previous-frame', 'next-frame', 'previous-note', 'next-note']);

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
    if (!$('more-actions').hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMore(false);
        more.focus();
      }
      return;
    }
    if (event.key === 'Escape' && compactLayout.matches && notesOpen) {
      event.preventDefault();
      setNotesOpen(false, true);
      return;
    }
    if (draft && OfflineShortcuts.matches(event, 'save-note')) {
      event.preventDefault();
      if (!event.repeat) composer.requestSubmit();
      return;
    }
    if (!reviewReady || event.target?.closest?.('textarea, input, select, [contenteditable], #old-video, #notes-divider, #notes-toggle, #notes-close')) return;
    const action = OfflineShortcuts.matchPlayer(event);
    if (!action) return;
    event.preventDefault();
    if (!event.repeat || repeatable.has(action)) keyActions[action]();
  }, { capture: true });

  async function start() {
    renderRuler();
    renderNotes();
    const recent = await fromDatabase('recent');
    if (loadSequence) return;
    if (recent) remembered = await fromDatabase(recent);
    if (loadSequence) return;
    if (remembered) {
      const file = await readHandle(remembered.handle, false);
      if (loadSequence) return;
      if (file) void loadVideo(file, { handle: remembered.handle });
      else showEmpty(remembered);
    } else {
      showEmpty(null);
    }
  }

  OfflinePlayback.mount({video, timelineSeek, getTimeline:()=>({...timelineWindow,duration,playheadTime}),
    setTimelineWindow, seek, toast});
  void start();
})();
