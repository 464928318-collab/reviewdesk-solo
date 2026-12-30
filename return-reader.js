// Read *only data* from returned files. Never create a document, run a script,
// or load a URL from the imported HTML, even for 0.2 cards without metadata.
(() => {
  'use strict';

  const MAX_FILE = 128 * 1024 * 1024;
  const MAX_ROWS = 5000;
  const payloadTag = '<scr' + 'ipt id="review-progress" type="application/json">';
  const endTag = '</scr' + 'ipt>';
  const invalid = '进度文件内容不完整或格式不正确，请让剪辑师重新保存进度副本。';
  const original = '这是最初的剪辑修改单，请选择剪辑师点击「保存进度副本」生成的 HTML 文件。';
  function check(ok, message = invalid) {
    if (!ok) throw new Error(message);
  }
  function string(value, max, required = false) {
    check(typeof value === 'string' && value.length <= max &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) && (!required || value.trim()));
    return value;
  }
  function date(value) {
    check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value));
    const parsed = new Date(value);
    check(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 19) === value.slice(0, 19));
    return parsed.toISOString();
  }
  function validateVideo(video) {
    check(video && Number.isSafeInteger(video.size) && video.size > 0 &&
      Number.isFinite(video.duration) && video.duration > 0 && typeof video.isExample === 'boolean');
    check(video.fingerprint === null || (typeof video.fingerprint === 'string' && /^[a-f0-9]{64}$/i.test(video.fingerprint)));
    return {
      name: string(video.name, 1024, true), size: video.size, duration: video.duration,
      fingerprint: video.fingerprint?.toLowerCase() ?? null, isExample: video.isExample,
    };
  }

  function validateRows(rows, video, legacy) {
    check(Array.isArray(rows) && rows.length > 0);
    check(rows.length <= MAX_ROWS, '单个进度副本不能超过 5000 条意见，请分批导出再回传。');
    const seen = new Set();
    return rows.map(row => {
      check(row && typeof row === 'object' && !Array.isArray(row));
      const { start, end, done, initialDone } = row;
      const id = string(row.id, 256, !legacy);
      const revision = string(row.revision, 256, !legacy);
      if (!legacy) {
        check(!seen.has(id), '进度文件中有重复的意见编号，未导入任何进度。');
        seen.add(id);
      }
      check(Number.isFinite(start) && start >= 0 && start <= video.duration + .2 &&
        (end === null || (Number.isFinite(end) && end >= start - (legacy ? .0005 : 0) && end <= video.duration + .2)),
        '进度文件中的时间码异常，请核对视频版本。');
      check(typeof done === 'boolean' && typeof initialDone === 'boolean');
      return { id, revision, start, end, text: string(row.text, 10000),
        category: string(row.category, 128), done, initialDone };
    });
  }

  function readCurrent(source, at) {
    const start = at + payloadTag.length;
    const end = source.indexOf(endTag, start);
    check(end > start && source.indexOf(payloadTag, start) === -1);
    const raw = source.slice(start, end);
    check(!raw.includes('<'));
    let packet;
    try { packet = JSON.parse(raw); } catch { throw new Error(invalid); }
    check(packet && packet.format === 'reviewdesk-progress' && packet.version === 1);
    check(packet.kind !== 'delivery', original);
    check(packet.kind === 'return');
    const video = validateVideo(packet.video);
    return {
      legacy: false, video, exportedAt: date(packet.exportedAt), returnedAt: date(packet.returnedAt),
      rows: validateRows(packet.rows, video, false),
    };
  }

  // 0.2.0 serialized a clone of the page, including visibly checked rows, but
  // no structured data. Parse only known text fields from that fixed template.
  const entities = { amp:'&', lt:'<', gt:'>', quot:'"', '#39':"'", apos:"'", nbsp:'\u00a0' };
  function decoded(value) {
    return value.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, key) => entities[key]);
  }
  function seconds(label) {
    const time = /^(?:(\d{2,6}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(label);
    check(time);
    return (Number(time[1] || 0) * 3600000 + Number(time[2]) * 60000 +
      Number(time[3]) * 1000 + Number(time[4])) / 1000;
  }
  function readLegacy(source) {
    // Reject stripped or malformed modern records instead of downgrading them.
    check(!source.includes('data-decision="') && !source.includes('id="review-progress"') &&
      !source.includes('name="review-progress"') && !source.includes("querySelector('#review-progress')"));
    const start = source.indexOf('<section aria-label="修改意见">');
    const end = source.indexOf('</section>', start);
    check(start > 0 && start < 256 * 1024 && end > start);
    const top = source.slice(0, start);
    check(top.includes('剪辑修改单') && top.includes('id="copy"') && top.includes('保存进度副本'));
    const name = /<span id="filename">([^<]{1,8192})<\/span>/.exec(top);
    const clip = /<input type="file" id="clip" [^>]{0,512}data-size="(\d+)" data-duration="([\d.]+)"[^>]{0,128}>/.exec(top);
    const count = /<progress id="meter"[^>]{0,100}max="(\d+)" value="(\d+)"/.exec(top);
    check(name && clip && count && +count[1] <= MAX_ROWS);
    const video = validateVideo({ name: decoded(name[1]), size:+clip[1], duration:+clip[2], fingerprint:null, isExample:false });
    const displayed = /<span>导出\s+(\d{4})\.(\d\d)\.(\d\d)\s+(\d\d):(\d\d)<\/span>/.exec(top);
    const exported = displayed && new Date(+displayed[1],+displayed[2]-1,+displayed[3],+displayed[4],+displayed[5]);
    const rows = [];
    let cursor = start;
    while (cursor < end) {
      const at = source.indexOf('<article', cursor);
      if (at === -1 || at >= end) break;
      const finish = source.indexOf('</article>', at);
      check(finish > at && finish < end && rows.length < MAX_ROWS);
      // No reason to copy a (possibly very large) image into a matching key.
      const block = source.slice(at, Math.min(finish, at + 80000));
      const state = /^<article class="note" data-status="(open|partial|done)" data-initial="(open|partial|done)">/.exec(block);
      const time = /<button type="button" class="time" data-time="([0-9.e+-]+)"[^>]{0,200}><svg[^>]{0,200}>[^]{0,600}?<\/svg>([\d:.]+)(?: – ([\d:.]+))?<\/button>/.exec(block);
      const text = /<p class="comment">([^<]*)<\/p>/.exec(block);
      const category = /<span class="category">([^<]{0,1024})<\/span>/.exec(block);
      const checkbox = /<label class="done"><input type="checkbox" [^>]{0,200}>/.exec(block);
      check(state && time && text && checkbox);
      const done = state[1] === 'done';
      check(done === / checked(?:="(?:checked)?")?>$/.test(checkbox[0]));
      check(Math.abs(+time[1] - seconds(time[2])) <= .00051);
      rows.push({ id:'', revision:'', start:+time[1], end:time[3] ? seconds(time[3]) : null,
        text:decoded(text[1]), category:decoded(category?.[1] || ''), done, initialDone:state[2] === 'done' });
      cursor = finish + 10;
    }
    check(rows.length === +count[1] && rows.filter(row => row.done).length === +count[2]);
    // Browsers turn bare boolean attributes into hidden="" when saving the
    // progress clone. A changed checkbox is independent evidence on older engines.
    check(clip[0].includes('hidden=""') || rows.some(row => row.done !== row.initialDone), original);
    return {
      legacy:true, video, exportedAt: exported && Number.isFinite(exported.getTime()) ? exported.toISOString() : '',
      returnedAt:'', rows:validateRows(rows,video,true),
    };
  }

  async function read(file) {
    check(file && Number.isSafeInteger(file.size) && file.size > 0, '进度文件为空，请重新选择。');
    check(file.size <= MAX_FILE, '进度文件超过 128 MB，请分批导出再回传。');
    check(!file.name || /\.html?$/i.test(file.name), '请选择剪辑师回传的 HTML 进度副本。');
    let source;
    try { source = (await file.text()).trim(); } catch { throw new Error('无法读取进度文件，请检查文件后重试。'); }
    check(/^<!doctype html>\s*<html\b/i.test(source) && /<\/html>$/i.test(source), '请选择完整的 HTML 进度副本。');
    const at = source.indexOf(payloadTag);
    return at < 0 ? readLegacy(source) : readCurrent(source,at);
  }
  window.OfflineReturns = Object.freeze({read});
})();
