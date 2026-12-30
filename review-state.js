// Local review state owns the text, images, round and director's decision.
// A returned sheet can only move a matched correction to the review queue.
(() => {
  'use strict';

  const revision = note => String(note.revision || note.updatedAt || note.id || '');
  function stage(note) {
    if (note.decision === 'approved' || note.decision === 'returned') return note.decision;
    return note.status === 'done' ? 'done' : 'open';
  }

  function checkMedia(record, reply) {
    const media = record?.media, video = reply?.video;
    if (!media || !Array.isArray(record.notes)) throw Error('请先打开导出意见时使用的原片。');
    if (typeof reply?.legacy !== 'boolean' || !Array.isArray(reply.rows) || !reply.rows.length || !video) {
      throw Error('未找到可导入的进度，请选择剪辑师保存的 HTML 进度副本。');
    }
    if (typeof video.name !== 'string' || !video.name || video.name.normalize() !== media.name?.normalize() ||
        !Number.isSafeInteger(video.size) || video.size <= 0 || video.size !== media.size ||
        !Number.isFinite(video.duration) || video.duration <= 0 || !Number.isFinite(media.duration) ||
        Math.abs(media.duration - video.duration) > 0.001) {
      throw Error('片名、文件大小或时长不符，请打开导出这份意见时使用的原片。');
    }
    // Version 0.2.0 did not include a fingerprint or a demo flag.
    if (!reply.legacy && (video.isExample !== !!media.demo ||
        (video.fingerprint ?? null) !== (media.fingerprint ?? null))) {
      throw Error('视频版本不符，请打开导出这份意见时使用的原片。');
    }
  }

  const ms = seconds => Math.round(seconds * 1000);
  const line = value => String(value ?? '').replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').normalize();

  function contentKey(item, legacyLocal = false) {
    if (!Number.isFinite(item.start) || item.start < 0 ||
        (item.end != null && (!Number.isFinite(item.end) || item.end < item.start))) return '';
    let text = line(item.text);
    if (legacyLocal && !text.trim()) {
      text = item.image || item.references?.length ? '请查看下方配图。' : '未填写文字意见。';
    }
    return JSON.stringify([ms(item.start), item.end == null ? null : ms(item.end), text, line(item.category).trim()]);
  }

  // Index both sides. A duplicate never wins by order, even if only one copy is checked.
  function indexUnique(items, getKey) {
    const index = new Map();
    for (const item of items) {
      const key = getKey(item);
      if (key) index.set(key, index.has(key) ? null : item);
    }
    return index;
  }

  function plan(record, reply) {
    checkMedia(record, reply);
    const legacy = reply.legacy;
    const stableId = item => typeof item.id === 'string' ? item.id : '';
    const rowKey = legacy ? row => contentKey(row) : stableId;
    const local = indexUnique(record.notes, legacy ? note => contentKey(note, true) : stableId);
    const incoming = indexUnique(reply.rows, rowKey);
    const entries = reply.rows.map(row => {
      const key = rowKey(row);
      const note = local.get(key) ?? null;
      const skip = reason => ({row, note, action:'skip', reason});
      const same = reason => ({row, note, action:'same', reason});
      if (!key || typeof row.done !== 'boolean') return skip('缺少匹配信息');
      if (!incoming.get(key)) return skip('回传中重复，已跳过');
      if (local.get(key) === null) return skip('匹配到多条本地意见');
      if (!note) return skip(legacy ? '时间码或原意见不符' : '未找到原意见');
      if (legacy) {
        // The old HTML only displayed local time to the minute. Never guess a new round.
        if (note.revision || note.decision === 'approved' || note.decision === 'returned' ||
            Date.parse(note.updatedAt) >= Date.parse(reply.exportedAt) + 60000) {
          return skip('旧版回传无法核对当前轮次');
        }
      } else {
        if (!row.revision || row.revision !== revision(note)) return skip('本地意见已更新或已复审');
        const signature = contentKey(row);
        if (!signature || signature !== contentKey(note)) return skip('时间码、内容或分类不符');
      }
      if (stage(note) === 'approved') return same('导演已通过');
      if (note.status === 'done') return same('本机已记录修改');
      if (!row.done) return same('尚未勾选，保留原状态');
      if (row.initialDone) return skip('导出时已勾选，保留本地状态');
      return {row, note, action:'update', reason:'已修改，待复审'};
    });
    const skipped = entries.filter(entry => entry.action === 'skip').length;
    const updates = entries.filter(entry => entry.action === 'update').length;
    return {entries, matched:entries.length - skipped, updates, skipped};
  }

  function merge(record, reply) {
    const changes = new Set(plan(record, reply).entries
      .filter(entry => entry.action === 'update').map(entry => entry.note));
    const importedAt = new Date().toISOString();
    const returnedAt = Number.isFinite(Date.parse(reply.returnedAt)) ? new Date(reply.returnedAt).toISOString() : '';
    return record.notes.map(note => changes.has(note) ? {
      ...note, status:'done', decision:'pending', importedAt, returnedAt,
    } : note);
  }

  // Advance the round even on undo. An earlier sheet must not reapply a superseded decision.
  function advance(note, decision, status, reason) {
    const now = new Date().toISOString();
    return {
      ...note, decision, status, reason, updatedAt:now,
      revision:globalThis.crypto?.randomUUID?.() || now + '-' + Math.random().toString(36).slice(2),
    };
  }

  function decide(note, decision, reason = '') {
    const current = stage(note);
    if (decision === 'pending' && (current === 'approved' || current === 'returned')) {
      return advance(note, 'pending', 'done', '');
    }
    if (current !== 'done' || !['approved','returned'].includes(decision)) {
      throw Error('请先选择一条已修改、待复审的意见。');
    }
    if (decision === 'returned' && String(reason).trim().length > 500) throw Error('返修理由请控制在 500 字以内。');
    return decision === 'returned' ? advance(note, decision, 'open', String(reason).trim())
      : advance(note, decision, 'done', '');
  }

  function manual(note) {
    const current = stage(note);
    if (current === 'approved' || current === 'returned') return {...note};
    return advance(note, 'pending', current === 'done' ? 'open' : 'done', '');
  }

  window.ReviewState = Object.freeze({revision, stage, plan, merge, decide, manual});
})();
