// Client-side delivery formats. No file path, playback handle or source video is serialized.
(() => {
  'use strict';

  const statusLabel = new Map([['open', '待修改'], ['partial', '部分完成'], ['done', '已修改']]);
  const clean = value => String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  const escape = value => clean(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const two = value => String(value).padStart(2, '0');
  function clock(seconds) {
    const ms = Math.round(seconds * 1000);
    const hours = Math.floor(ms / 3600000);
    return (hours ? two(hours) + ':' : '') + two(Math.floor(ms / 60000) % 60) + ':' +
      two(Math.floor(ms / 1000) % 60) + '.' + String(ms % 1000).padStart(3, '0');
  }
  function dateText(value) {
    const date = new Date(value);
    if (!value || !Number.isFinite(date.getTime())) return '';
    return [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('.') + '   ' +
      two(date.getHours()) + ':' + two(date.getMinutes());
  }

  // Only embed known raster formats. Do not carry web URLs or SVG over to a recipient.
  function raster(value) {
    if (typeof value !== 'string') return '';
    const prefix = /^data:image\/(jpeg|png|gif|webp);base64,/i.exec(value);
    if (!prefix) return '';
    const bytes = value.slice(prefix[0].length);
    if (!bytes || bytes.length % 4 || /[^a-zA-Z0-9+/]/.test(bytes.replace(/={1,2}$/, ''))) return '';
    const signature = atob(bytes.slice(0, 16));
    const valid = {
      jpeg: signature.startsWith('\xff\xd8\xff'),
      png: signature.startsWith('\x89PNG\r\n\x1a\n'),
      gif: signature.startsWith('GIF87a') || signature.startsWith('GIF89a'),
      webp: signature.startsWith('RIFF') && signature.slice(8) === 'WEBP',
    };
    return valid[prefix[1].toLowerCase()] ? value : '';
  }

  function prepare(review) {
    const video = review.video || {};
    const name = clean(video.name);
    const title = clean(review.title).trim() || name.replace(/\.[^.]+$/, '') || '未命名视频';
    const author = clean(review.author).trim();
    const rows = review.notes.map(note => {
      const start = note.start;
      const end = note.end ?? null;
      if (!Number.isFinite(start) || start < 0 ||
          (end !== null && (!Number.isFinite(end) || end < start))) {
        throw new Error('有一条意见的时间码无效，请核对后重新导出。');
      }
      const images = [];
      let missing = 0;
      function addImage(src, name, kind) {
        const data = raster(src);
        if (data) images.push({ data, name, kind });
        else missing++;
      }
      if (note.annotatedImage) addImage(note.annotatedImage, '标注截图', 'frame');
      if (Array.isArray(note.references)) {
        note.references.forEach((image, i) => addImage(image?.src, clean(image?.name) || '参考图 ' + (i + 1), 'reference'));
      }
      const decision = ['approved', 'returned'].includes(note.decision) ? note.decision : 'pending';
      return {
        id: clean(note.id), revision: clean(note.revision), decision,
        reason: decision === 'returned' ? clean(note.reason).trim() : '',
        start, end, time: clock(start) + (end === null ? '' : ' – ' + clock(end)),
        category: clean(note.category).trim(), text: clean(note.text),
        status: decision === 'approved' ? 'done' : statusLabel.has(note.status) ? note.status : 'open',
        author: clean(note.author).trim() || author,
        images, missing,
      };
    }).sort((a, b) => a.start - b.start);
    return { name, title, author, date: dateText(review.exportedAt), rows, video };
  }

  function csvCell(value) {
    // Quote every field, neutralize formula prefixes even after spaces or format controls.
    const cell = clean(value).replace(/[\r\n\t]+/g, ' ');
    const safe = /^[\s\p{Cf}\p{Cc}]*[=+\-@＝＋－＠]/u.test(cell) ? "'" + cell : cell;
    return '"' + safe.replaceAll('"', '""') + '"';
  }

  function csv(review) {
    const { title, name, rows } = prepare(review);
    const lines = [['序号', '片名', '视频文件', '起始时间码', '结束时间码', '类别', '修改意见', '处理状态', '提出人', '标注截图', '参考图文件名', '导演复审', '返修说明']];
    rows.forEach((row, i) => lines.push([
      i + 1, title, name, clock(row.start), row.end === null ? '' : clock(row.end), row.category,
      row.text, statusLabel.get(row.status), row.author,
      row.images.some(image => image.kind === 'frame') ? '有' : '无',
      row.images.filter(image => image.kind === 'reference').map(image => image.name).join('、'),
      row.decision === 'approved' ? '导演已通过' : row.decision === 'returned' ? '需返修' : '', row.reason,
    ]));
    return '\ufeff' + lines.map(line => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  const paths = {
    film: 'M3 4h18v16H3zM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4',
    print: 'M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6zM17 11.5h1',
    save: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
    search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0zM16 16l5 5',
    close: 'M5 5l14 14M5 19 19 5',
    focus: 'M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M9 8l6 4-6 4z',
    zoom: 'M4 10V4h6m4 0h6v6M4 14v6h6m4 0h6v-6',
  };
  const icon = key => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[key]}"/></svg>`;

  function item(row, i, author) {
    const approved = row.decision === 'approved';
    const label = approved ? '导演已通过' : statusLabel.get(row.status);
    const media = row.images.map(({ data, name, kind }) => `<figure>
      <button class="zoom" type="button" aria-label="放大查看${escape(name)}"><img alt="${escape(name)}" src="${data}"><span class="interactive">${icon('zoom')}</span></button>
      <figcaption>${kind === 'reference' ? '参考图 · ' : ''}${escape(name)}</figcaption></figure>`).join('');
    return `<article class="note" data-status="${row.status}" data-initial="${row.status}" data-decision="${row.decision}">
      <header class="note-top">
        <span class="num">${two(i + 1)}</span>
        <button type="button" class="time" data-time="${row.start}" title="选择本机原片后定位此处">${icon('focus')}${row.time}</button>
        ${row.category ? `<span class="category">${escape(row.category)}</span>` : ''}
        <label class="done"><input type="checkbox" class="interactive" aria-label="第 ${i + 1} 条已修改"${approved ? ' disabled' : ''}${row.status === 'done' ? ' checked' : ''}><span>${label}</span></label>
      </header>
      <p class="comment">${escape(row.text.trim() ? row.text : (media ? '请查看下方配图。' : '未填写文字意见。'))}</p>
      ${row.decision === 'returned' ? '<div class="revision"><strong>需返修</strong><span>' + escape(row.reason || '请按原意见继续修改，完成后重新勾选。') + '</span></div>' : ''}
      ${row.author && row.author !== author ? `<div class="by">提出人　${escape(row.author)}</div>` : ''}
      ${row.missing ? `<p class="warn">有 ${row.missing} 张图片无法显示，请向审片人索取原图。</p>` : ''}
      ${media ? `<div class="pictures">${media}</div>` : ''}
    </article>`;
  }


  // Serialized inside each document, with no access to the desktop APIs.
  function setupReader() {
    'use strict';
    const el = id => document.getElementById(id);
    const rows = Array.from(document.querySelectorAll('article.note'));
    const player = el('player');
    const chooser = el('clip');
    const query = el('query');
    const unfinished = el('unfinished');
    const announce = message => { el('message').textContent = message; };
    // A clean snapshot keeps local filenames, video URLs, filters and the enlarged image out of saved copies.
    const original = document.documentElement.cloneNode(true);
    const searchText = rows.map(row => row.innerText.toLowerCase());
    const rowInput = row => row.querySelector('.done input');
    const setStatus = (row, done) => {
      if (row.dataset.decision === 'approved') return;
      const partial = row.dataset.initial === 'partial';
      row.dataset.status = done ? 'done' : partial ? 'partial' : 'open';
      row.querySelector('.done span').textContent = done ? '已修改' : partial ? '部分完成' : '待修改';
    };
    function update() {
      const term = query.value.trim().toLowerCase();
      let visible = 0;
      let completed = 0;
      rows.forEach((row, i) => {
        const done = rowInput(row).checked;
        if (done) completed++;
        row.hidden = (unfinished.checked && done) || !searchText[i].includes(term);
        if (!row.hidden) visible++;
      });
      el('completed').textContent = completed;
      el('meter').value = completed;
      el('matches').textContent = visible === rows.length ? '' : '显示 ' + visible + ' 条';
      el('empty').hidden = !!visible;
    }
    rows.forEach(row => rowInput(row).addEventListener('change', event => {
      setStatus(row, event.target.checked);
      update();
      announce('勾选只在当前页面生效。要保留或回传进度，请点「保存进度副本」。');
    }));
    query.addEventListener('input', update);
    unfinished.addEventListener('change', update);
    el('clear').addEventListener('click', () => {
      query.value = '';
      unfinished.checked = false;
      update();
      query.focus();
    });
    el('print').addEventListener('click', () => window.print());

    el('copy').addEventListener('click', () => {
      const dataNode = original.querySelector('#review-progress');
      const progress = JSON.parse(dataNode.textContent);
      progress.kind = 'return';
      progress.returnedAt = new Date().toISOString();
      original.querySelectorAll('article.note').forEach((row, index) => {
        const checked = row.dataset.decision === 'approved' || rowInput(rows[index]).checked;
        progress.rows[index].done = checked;
        rowInput(row).toggleAttribute('checked', checked);
        setStatus(row, checked);
      });
      // JSON inside a raw-text script must never contain an HTML closing tag.
      dataNode.textContent = JSON.stringify(progress).replaceAll('<', '\\u003c');
      original.querySelector('#completed').textContent = el('completed').textContent;
      original.querySelector('#meter').value = el('meter').value;
      const data = new Blob(['<!doctype html>\n', original.outerHTML], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(data);
      const link = document.createElement('a');
      link.href = url;
      link.download = el('title').textContent.slice(0, 60).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') + ' · 修改进度.html';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      announce('进度副本已生成。请将新下载的 HTML 发给导演，导演可直接拖入离线版复审。');
    });

    const gallery = el('gallery');
    document.querySelectorAll('.zoom').forEach(button => button.addEventListener('click', () => {
      const source = button.querySelector('img');
      el('caption').textContent = button.parentElement.querySelector('figcaption').textContent;
      el('large').alt = source.alt;
      el('large').src = source.src;
      if (typeof gallery.showModal === 'function') gallery.showModal();
      else gallery.setAttribute('open', '');
    }));
    function closeGallery() {
      if (typeof gallery.close === 'function') gallery.close();
      else gallery.removeAttribute('open');
    }
    el('dismiss').addEventListener('click', closeGallery);
    gallery.addEventListener('click', event => {
      if (event.target === gallery || event.target === el('large')) closeGallery();
    });
    gallery.addEventListener('close', () => el('large').removeAttribute('src'));

    let objectUrl;
    let target;
    function release() {
      if (objectUrl) {
        player.pause();
        player.removeAttribute('src');
        player.load();
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
      document.body.classList.remove('watching');
      el('preview').hidden = true;
      rows.forEach(row => row.classList.remove('current'));
    }
    function seek(button) {
      player.pause();
      player.currentTime = Math.min(Number(button.dataset.time), player.duration);
      rows.forEach(row => row.classList.toggle('current', row === button.closest('.note')));
      el('now').textContent = button.textContent;
      if (player.getBoundingClientRect().top > window.innerHeight || player.getBoundingClientRect().top < 0) {
        player.scrollIntoView({ block: 'center' });
      }
    }
    el('choose').addEventListener('click', () => { target = null; chooser.click(); });
    document.querySelectorAll('.time').forEach(button => button.addEventListener('click', () => {
      target = button;
      if (objectUrl && player.readyState >= 1) seek(button);
      else if (!objectUrl) chooser.click();
    }));
    chooser.addEventListener('change', () => {
      const file = chooser.files[0];
      if (!file) return;
      chooser.value = '';
      const name = el('filename').textContent;
      if ((name && name.normalize() !== file.name.normalize()) ||
          (Number(chooser.dataset.size) > 0 && Number(chooser.dataset.size) !== file.size)) {
        announce('文件名或大小不符。请核对版本，选择原片「' + name + '」。');
        return;
      }
      release();
      objectUrl = URL.createObjectURL(file);
      player.src = objectUrl;
      announce('正在从本机读取视频…');
    });
    player.addEventListener('loadedmetadata', () => {
      if (!objectUrl) return;
      const duration = Number(chooser.dataset.duration);
      if (!Number.isFinite(player.duration) || (duration > 0 && Math.abs(duration - player.duration) > 1)) {
        release();
        announce('视频时长不符，请核对原片版本。');
        return;
      }
      el('preview').hidden = false;
      document.body.classList.add('watching');
      announce('已关联本机原片。点击任意时间码定位画面。');
      if (target) seek(target);
    });
    player.addEventListener('error', () => {
      if (!objectUrl) return;
      release();
      announce('无法播放此视频，请检查文件和浏览器的格式支持。仍可查看意见和配图。');
    });
    el('detach').addEventListener('click', () => {
      release();
      el('now').textContent = '';
      announce('已关闭原片。');
    });
    window.addEventListener('pagehide', release);
    document.documentElement.classList.add('js');
    update();
  }


  const style = `
    :root {color-scheme:light;--ink:#192e30;--muted:#576f72;--teal:#096d5d;--line:#d8e3df;--tint:#e5f5ee}
    * {box-sizing:border-box}
    body {margin:0;color:var(--ink);background:#f1f5f3;font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
    button,input {font:inherit;color:inherit}
    button {border:0;background:none;padding:0;text-align:inherit}
    .interactive,[hidden],dialog:not([open]) {display:none!important}
    .js .interactive:not([hidden]) {display:inline-flex!important}
    .js button,.js label.done,.js input[type=checkbox] {cursor:pointer}
    :focus-visible {outline:3px solid #5a9fe4;outline-offset:3px}
    input[type=checkbox] {accent-color:var(--teal);width:16px;height:16px;margin:0}
    svg {display:inline-block;width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}
    .page {width:min(1040px,calc(100% - 48px));margin:32px auto 52px}
    .cover {border-radius:17px;background:#132f31;color:#f8fffc;padding:24px 30px 26px}
    .top,.actions,.heading,.filters,.status,.note-top,.split,.note-top label,.tool,.filter,.time,.mark,.preview-top {
      display:flex;align-items:center;gap:10px
    }
    .top,.heading,.split,.preview-top {justify-content:space-between}
    .top,.actions,.heading,.filters,.note-top {flex-wrap:wrap}
    .heading {margin-top:26px;align-items:flex-end;gap:20px}
    .mark {color:#a0ead5;font-size:14px;font-weight:700;letter-spacing:.09em}
    .mark svg {width:22px;height:22px}
    .tool {border:1px solid #bce2d63d;border-radius:8px;min-height:35px;padding:5px 12px;font-size:13px;color:#f5fffd;gap:7px}
    .tool:hover {background:#ffffff1c}
    .tool.main {background:#b0f2dc;color:#113b38;border-color:#b0f2dc;font-weight:650}
    .tool.main:hover {background:#ceffed}
    .identity {min-width:0;flex:1 1 380px}
    h1 {font-size:clamp(24px,3.2vw,34px);line-height:1.3;margin:0 0 10px;letter-spacing:.005em}
    h1,.meta,figcaption,.by,.note-top,.preview-top {overflow-wrap:anywhere}
    .meta {display:flex;flex-wrap:wrap;column-gap:17px;color:#cfdfdc;font-size:13px}
    .meta + .meta {margin-top:3px;color:#acbfbc}
    .summary {flex:0 1 212px;font-size:13px;color:#d8ebe6}
    .summary b {color:#b0f2dc;font-size:21px;font-variant-numeric:tabular-nums}
    progress {display:block;width:100%;appearance:none;background:#ffffff26;border:none;border-radius:5px;overflow:hidden;height:6px;margin-top:8px}
    progress::-webkit-progress-bar {background:#ffffff10}
    progress::-webkit-progress-value {background:#89dabc}
    progress::-moz-progress-bar {background:#89dabc}
    #message {width:100%;margin:13px 1px 0;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
    .filters {width:100%;margin:19px 0 16px;gap:16px}
    .search {display:flex;align-items:center;gap:8px;padding:8px 12px;background:white;border-radius:9px;border:1px solid #cfddd8;flex:1;color:var(--muted);min-width:170px}
    .search:focus-within {border-color:var(--teal)}
    #query {border:0;outline:0;background:none;flex:1;width:60px;font-size:14px;color:var(--ink)}
    .filter {font-size:14px;cursor:pointer;gap:7px}
    #matches,.by {font-size:13px;color:var(--muted)}
    #empty {margin:20px auto;text-align:center;padding:36px 12px;color:var(--muted)}
    #clear {margin-inline-start:12px;color:var(--teal);font-weight:650}
    .note {border-radius:13px;border:1px solid var(--line);background:white;padding:19px 24px;box-shadow:0 2px 4px #14312a05;margin-top:13px}
    .js .note:first-child {margin-top:0}
    .current {outline:2px solid var(--teal);outline-offset:-1px}
    .note-top {gap:10px 14px}
    .num {color:#6a8080;font:600 14px/1.35 ui-monospace,monospace;min-width:1.6em}
    .time {border-radius:6px;padding:5px 9px;gap:6px;color:#085e51;background:var(--tint);font:650 14px/1.4 ui-monospace,Consolas,monospace;overflow-wrap:anywhere;min-width:0}
    .js .time:hover {background:#c6ecdc}
    .category {font-size:13px;color:#37595c;border-left:1px solid #d1deda;padding-left:13px}
    .done {margin-left:auto;gap:7px;font-size:13px;font-weight:600;color:#8e4f19}
    [data-status=done] .done {color:var(--teal)}
    .js [data-decision=approved] .done,.js .done input:disabled {cursor:default}
    .revision {display:flex;gap:10px;align-items:baseline;margin-top:10px;padding:9px 12px;background:#fff1e9;color:#823814;border-radius:7px;font-size:14px}
    .revision strong {white-space:nowrap}
    .revision span {white-space:pre-wrap;overflow-wrap:anywhere}
    [data-status=done] .revision {color:#526661;background:#edf4f1}
    .comment {margin:13px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:16px;line-height:1.72}
    .by,.warn {margin:7px 0 0}
    .warn {color:#934f0d;font-size:14px}
    .pictures {display:flex;align-items:flex-start;flex-wrap:wrap;gap:14px;margin-top:14px}
    figure {width:min(45%,360px);min-width:0;margin:0}
    figure:only-child {width:min(100%,420px)}
    .zoom {width:100%;background:#eef3f1;display:block;border-radius:8px;overflow:hidden;position:relative}
    .js button.zoom {cursor:zoom-in}
    .zoom img {width:100%;max-height:245px;object-fit:contain;display:block}
    .zoom span {position:absolute;bottom:8px;right:8px;background:#0b1d1fbc;color:#fff;border-radius:6px;padding:5px}
    figcaption {font-size:12px;margin-top:5px;color:var(--muted)}
    dialog {max-width:96vw;max-height:96vh;border:0;border-radius:12px;padding:14px;color:#fff;background:#122122}
    dialog::backdrop {background:#031111dc}
    dialog .split {padding:0 0 10px;font-size:14px;overflow-wrap:anywhere}
    #large {display:block;max-width:90vw;max-height:80vh;object-fit:contain;margin:auto;cursor:zoom-out}
    #dismiss,#detach {display:flex;padding:5px;flex:none}
    .watching .page {width:min(1480px,calc(100% - 48px))}
    .watching .desk {display:grid;grid-template-columns:minmax(0,1fr) minmax(420px,1fr);align-items:start;gap:16px}
    #preview {position:sticky;top:12px;background:#102223;color:white;border-radius:12px;padding:10px;overflow:hidden;z-index:1}
    #player {display:block;width:100%;max-height:calc(100vh - 96px);border-radius:5px;background:#000}
    .preview-top {font-size:13px;padding:0 2px 8px}
    #now {color:#a0ead5;font-family:ui-monospace,monospace}
    @media(max-width:870px){
      .watching .desk {display:block}
      #preview {top:0;margin-bottom:14px}
      #player {max-height:32vh}
    }
    @media(max-width:670px){
      .page,.watching .page {width:calc(100% - 24px);margin:12px auto 30px}
      .cover {padding:17px}
      .heading {margin-top:18px}
      .summary {flex-basis:100%}
      .actions {gap:6px}
      .tool {padding:5px 8px;font-size:12px}
      .tool svg {display:none}
      .note {padding:15px}
      .note-top {gap:7px}
      .time {font-size:13px;padding:5px}
      .category {border:none;padding:0}
      .filters {gap:9px}
      .comment {font-size:15px}
      figure {width:100%}
      #message {font-size:12px}
    }
    @page {size:A4;margin:14mm 14mm 16mm}
    @media print {
      :root {color-scheme:light}
      body {background:white;font-size:10pt;color:#172a2b}
      .page,.watching .page {width:auto;margin:0}
      .cover {padding:0 0 4mm;border-bottom:1.6pt solid #245b57;background:white;border-radius:0;break-inside:avoid;break-after:avoid}
      .mark,.cover,.summary,.summary b,.meta,.meta + .meta {color:#183e3c}
      .mark {font-size:10pt}
      .heading {margin-top:2mm;gap:3mm}
      h1 {font-size:18pt;margin:0 0 2mm}
      .meta,.summary {font-size:9pt}
      .summary {flex-basis:44mm}
      .summary b {font-size:11pt}
      .js .interactive:not([hidden]),.interactive,dialog,#preview,#empty,progress {display:none!important}
      .watching .desk,.note[hidden],.note {display:block!important}
      .note,.js .note:first-child {margin:0;border:0;border-bottom:1px solid #cad6d2;border-radius:0;box-shadow:none;outline:0;padding:4.2mm 0;break-inside:avoid}
      .note-top {break-after:avoid}
      .time {border:0;padding:0;background:none;font-size:10pt}
      .time svg {display:none}
      .revision {padding:2mm 3mm;font-size:10pt}
      .comment,.warn,.by {font-size:10.5pt;line-height:1.55;overflow-wrap:anywhere;white-space:pre-wrap;margin-top:2mm;widows:2;orphans:2}
      .pictures {display:block;margin-top:2.5mm}
      figure,figure:only-child {display:inline-block;vertical-align:top;width:48%;margin:0 1.5% 2mm 0;break-inside:avoid}
      figure:only-child {width:65%}
      .zoom {display:block;padding:0;overflow:visible;background:white;border-radius:0}
      .zoom img {max-height:60mm;width:auto;max-width:100%;height:auto;object-fit:contain}
      figcaption {font-size:8pt;margin:1mm 0 0}
      .done span,.category {font-size:9pt}
    }
  `;


  function html(review) {
    const { title, name, author, rows, video, date } = prepare(review);
    const size = Number.isSafeInteger(video.size) && video.size > 0 ? video.size : 0;
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const done = rows.filter(row => row.status === 'done').length;
    // Only the integration keys and row snapshots are needed for matching. The
    // editable image layers, clip paths and director decisions never come back.
    const progress = JSON.stringify({
      format: 'reviewdesk-progress', version: 1, kind: 'delivery',
      video: { name, size, duration, isExample: video.isExample === true,
        fingerprint: typeof video.fingerprint === 'string' && /^[0-9a-f]{64}$/i.test(video.fingerprint)
          ? video.fingerprint.toLowerCase() : null },
      exportedAt: review.exportedAt, returnedAt: '',
      rows: rows.map(({ id, revision, start, end, category, text, status }) => ({
        id, revision, start, end, text, category, done: status === 'done', initialDone: status === 'done',
      })),
    }).replaceAll('<', '\\u003c');
    const payload = '<scr' + 'ipt id="review-progress" type="application/json">' + progress + '</scr' + 'ipt>';
    const script = '<scr' + 'ipt>(' + setupReader.toString() + ')();</scr' + 'ipt>';
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; media-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} · 剪辑修改单</title>
<style>${style}</style>
</head>
<body>
<main class="page">
  <header class="cover">
    <div class="top">
      <div class="mark">${icon('film')}剪辑修改单</div>
      <div class="actions interactive">
        <input type="file" id="clip" accept="video/*,.mov,.m4v,.mkv,.mp4,.webm" data-size="${size}" data-duration="${duration}" hidden>
        <button type="button" class="tool" id="choose">${icon('focus')}选择本机原片</button>
        <button type="button" class="tool" id="print" title="打印全部意见，或在打印窗口中选择保存为 PDF">${icon('print')}打印 / PDF</button>
        <button type="button" class="tool main" id="copy">${icon('save')}保存进度副本</button>
      </div>
    </div>
    <div class="heading">
      <div class="identity">
        <h1 id="title">${escape(title)}</h1>
        <div class="meta"><span id="filename">${escape(name)}</span>${duration ? `<span>时长 ${clock(duration)}</span>` : ''}</div>
        <div class="meta">${author ? `<span>审片　${escape(author)}</span>` : ''}${date ? `<span>导出　${escape(date)}</span>` : ''}</div>
      </div>
      <div class="summary">
        <div class="split"><span>共 <b>${rows.length}</b> 条意见</span><span>已修改 <b id="completed">${done}</b> 条</span></div>
        <progress id="meter" aria-label="修改进度" max="${rows.length || 1}" value="${done}"></progress>
      </div>
    </div>
  </header>
  <p class="interactive" id="message" role="status">选择本机原片可按时间码看片。勾选后点「保存进度副本」，将新下载的 HTML 发回导演。</p>
  <div class="filters interactive">
    <label class="search">${icon('search')}<input id="query" type="search" placeholder="搜索意见、类别或时间码" aria-label="搜索修改意见"></label>
    <label class="filter"><input id="unfinished" type="checkbox">只看未完成</label>
    <span id="matches" role="status"></span>
  </div>
  <div class="desk">
    <aside id="preview" hidden>
      <div class="preview-top"><span>本机原片</span><span id="now"></span><button id="detach" type="button" aria-label="关闭原片">${icon('close')}</button></div>
      <video id="player" controls playsinline aria-label="本机原片"></video>
    </aside>
    <section aria-label="修改意见">
      ${rows.map((row, i) => item(row, i, author)).join('\n')}
      <div id="empty" hidden>没有符合条件的意见。<button type="button" id="clear">清除筛选</button></div>
    </section>
  </div>
</main>
<dialog id="gallery" aria-labelledby="caption"><div class="split"><span id="caption"></span><button type="button" id="dismiss" aria-label="关闭大图">${icon('close')}</button></div><img id="large" alt=""></dialog>
${payload}
${script}
</body>
</html>`;
  }

  window.OfflineHandoff = Object.freeze({ html, csv });
})();

