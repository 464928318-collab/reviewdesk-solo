import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { setImmediate as nextTurn } from 'node:timers/promises';

const source = readFileSync(new URL('../history.js', import.meta.url), 'utf8');
const shot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const json = value => new Blob([JSON.stringify(value)]);
const named = (name, bytes) => Object.assign(new Blob([bytes]), { name });
const oldFile = named('旧片.mp4', 'ABCD');
const fingerprint = createHash('sha256').update('ABCDABCD旧片.mp4|4').digest('hex');
function exported() {
  return { format: 'offline-video-review', version: 1,
    video: {name: oldFile.name, size: 4, duration: 80, fingerprint, fingerprintMethod: 'sha256-edge-256k-name-size-v1'},
    notes: [{start: 8, end: null, text: '单点'}, {start: 1.8, end: 3.5, text: '片段', annotatedImage: shot}] };
}

function harness() {
  const nodes = new Map();
  class Element {
    constructor() {
      this.events = {};
      this.children = [];
      this.classList = { toggle() {} };
      this.firstElementChild = this.lastElementChild = this.lastChild = {};
      this.attrs = new Set();
    }
    addEventListener(name, listener) { this.events[name] = listener; }
    setAttribute(key) { this.attrs.add(key); }
    removeAttribute(key) { this.attrs.delete(key); }
    closest() { return this; }
    querySelector() { return this; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    dataset = {};
    pause() {}
    load() {}
  }
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  }
  const document = {
    getElementById: el,
    createElement: () => new Element(),
    createDocumentFragment: () => new Element(),
  };
  const window = { confirm() { throw Error('不应弹出人工核对窗口'); } };
  runInNewContext(source, {document, window, crypto: webcrypto, TextEncoder, atob, AbortController,
    URL: { createObjectURL: () => 'blob:offline', revokeObjectURL() {} }, Image: Element,
    OfflineFrames: { inspect: async () => null } });
  const record = { notes: [{ text: '本版意见' }], media: {name: '新版.mp4'} };
  const notices = [];
  const { create, readPackage } = window.OfflineHistory;
  const ui = create({ video: new Element(), current: () => record, persist: async () => true,
    time: String, clock: () => 0, noteTime: () => '', toast: msg => notices.push(msg),
    identifyFile: async file => ({key:file.name}) });
  ui.sourceReady(named('新版.mp4', 'not old'), 'blob:current');
  async function choose(id, file) {
    const busy = el(id === 'compare-file' ? 'compare-open' : 'history-import');
    const input = el(id);
    input.files = [file];
    input.events.change();
    for (let i = 0; i < 1000 && busy.attrs.has('aria-busy'); ++i) await nextTurn();
    assert.ok(!busy.attrs.has('aria-busy'));
    await nextTurn();
  }
  return { readPackage, el, notices, choose, record };
}

test('离线导出可作为旧版参考，保留截图、片段结束时间，按时间排序',async () => {
  const {readPackage} = harness();
  const history = await readPackage(json(exported()));
  assert.equal(history.standalone, true);
  assert.equal(history.target, null);
  assert.equal(history.notes[0].start, 1.8);
  assert.equal(history.notes[0].end, 3.5);
  assert.equal(history.notes[0].image, shot);
  assert.equal(history.notes[1].end, null);
});

test('只读展示旧版导演判定，待复审与未修改分开，返修说明只作为纯文字显示', async () => {
  const {el,record,choose} = harness();
  const reason = '<b>再调整</b>' + '亮'.repeat(500);
  const notes = [
    {start:1, status:'done', decision:'approved', reason:'不应显示'},
    {start:2, status:'open', decision:'returned', reason},
    {start:3, status:'done', decision:'pending'},
    {start:4, status:'open', decision:'pending'},
    {start:5, status:'done', decision:'未知判定', reason:'不应显示'},
    {start:6, status:'done'},
  ];
  await choose('history-input', json({...exported(),notes}));
  const cards = el('history-list').children[0].children;
  const labels = cards.map(card => card.children[0].children[1].children[0].textContent);
  assert.deepEqual(labels, ['导演已通过','需返修','待复审','待修改','已修改','已修改']);
  const reasons = cards.flatMap(card => card.children.filter(child => child.className === 'reason-copy'));
  assert.equal(reasons.length,1);
  assert.equal(reasons[0].children[1].textContent,reason.slice(0,500));
  assert.equal(record.history.notes[4].decision,'');
  assert.ok(record.history.notes.every(note => note.decision === 'returned' || !note.reason));
  assert.deepEqual(record.notes,[{text:'本版意见'}]);
});

test('兼容含目标视频的历史包，同时拦截颠倒的版本',async () => {
  const {readPackage} = harness();
  const pkg = exported();
  pkg.format = 'offline-review-history';
  pkg.notes[0].decision = 'returned';
  pkg.notes[0].reason = '旧格式未定义此字段';
  pkg.video.versionNumber = 1;
  pkg.target = {name:'新片.mp4',versionNumber:2};
  const history = await readPackage(json(pkg));
  assert.equal(history.target.name, '新片.mp4');
  assert.equal(history.notes[1].decision,'');
  assert.equal(history.notes[1].reason,'');
  pkg.target.versionNumber = 1;
  await assert.rejects(readPackage(json(pkg)),/新旧版信息有误/);
});

test('拒绝损坏、过大及异常时间范围的文件，跳过外链、SVG 及伪装成截图的内容', async () => {
  const {readPackage} = harness();
  await assert.rejects(readPackage(new Blob(['{'])),/无法读取/);
  await assert.rejects(readPackage({size:65*1024*1024}),/64 MB/);
  await assert.rejects(readPackage(json({})),/格式/);
  for (const end of [0, 200]) {
    await assert.rejects(readPackage(json({...exported(),notes:[{start:1,end}]})),/时间码/);
  }
  const notes = ['https://example.invalid/photo.jpg','data:image/svg+xml;base64,PHN2Zz4=','data:image/png;base64,PGh0bWw+','data:image/jpeg;base64,###'].map(annotatedImage => ({ start:2, text:'<b>请核对</b>', annotatedImage }));
  const history = await readPackage(json({...exported(), notes}));
  assert.ok(history.notes.every(note=>note.image===null && note.text==='<b>请核对</b>'));
  assert.equal(history.omittedImages, notes.length);
});

test('先导入意见再选旧片，核对同大小不同内容的文件，也支持已改名的原片',async () => {
  const {el,record,notices,choose} = harness();
  await choose('history-input', json(exported()));
  assert.equal(record.history.notes.length,2);
  assert.deepEqual(record.notes,[{text:'本版意见'}]);
  await choose('compare-file', named('旧片.mp4','ABCE'));
  assert.match(notices.at(-1), /不匹配/);
  assert.equal(el('old-video').src, undefined);
  await choose('compare-file', named('旧片-已改名.mp4','ABCD'));
  assert.equal(el('old-video').src,'blob:offline');
});

test('先选片再导入，换错意见文件时保留上次历史意见、旧片及当前意见',async () => {
  const {el,record,notices,choose} = harness();
  await choose('compare-file', oldFile);
  await choose('history-input', json(exported()));
  const previous = record.history;
  assert.equal(previous.video.name, oldFile.name);
  const other = exported();
  other.video.fingerprint = '0'.repeat(64);
  await choose('history-input', json(other));
  assert.match(notices.at(-1), /不匹配/);
  assert.equal(record.history, previous);
  assert.equal(el('old-video').src,'blob:offline');
  assert.deepEqual(record.notes,[{text:'本版意见'}]);
});
