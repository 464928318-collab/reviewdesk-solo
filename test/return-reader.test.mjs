import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const readSource = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const window = {};
runInNewContext(readSource('handoff.js'), { window, atob });
runInNewContext(readSource('return-reader.js'), { window });
const {read} = window.OfflineReturns;
const file = (source, name = '回传.HTML') => Object.assign(new Blob([source]), {name});
const packetTag = /<script id="review-progress" type="application\/json">([^<]*)<\/script>/;
const fixture = () => window.OfflineHandoff.html({
  exportedAt:'2026-12-30T10:24:06.070Z',
  video:{name:'示例 & 山野.mp4',size:1250,duration:48,fingerprint:'b'.repeat(64),isExample:false},
  notes:[
    { id:'B', revision:'v3', start:21, end:30.002, text:'调整</script>声音', category:'声音', status:'open',decision:'returned',reason:'再轻一些。'},
    { id:'A', revision:'v2', start:4.5, text:'补字幕', category:'字幕', status:'done',decision:'approved' },
  ],
});

// Run the exact self-contained save handler against a lightweight, offline DOM.
async function saveCopy(source, states) {
  const raw = source.match(packetTag)[1];
  const original = {textContent:raw};
  const inputs = states.map(checked => ({ checked, addEventListener() {}, toggleAttribute() {} }));
  const rows = inputs.map((input,i) => ({
    dataset:{decision:i === 0 ? 'approved' : 'returned'}, innerText:'',
    querySelector: selector => selector === '.done input' ? input : {},
  }));
  const elements = new Map();
  function getElementById(id) {
    if (!elements.has(id)) elements.set(id,{textContent:'',value:'',addEventListener(type,fn){ this[type]=fn; }});
    return elements.get(id);
  }
  const docCopy = {
    querySelectorAll: () => rows,
    querySelector: sel => sel === '#review-progress' ? original : {},
    get outerHTML() {return source.slice(source.indexOf('<html')).replace(raw, () => original.textContent);}
  };
  const document = {
    documentElement:{cloneNode:() => docCopy, classList:{add(){}}},
    getElementById,querySelectorAll: selector => selector === 'article.note' ? rows : [],
    body:{append(){}},createElement: () => ({ click(){},remove(){} }),
  };
  let download;
  runInNewContext(source.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document,window:{addEventListener(){}}, Blob, setTimeout(){},
    URL:{createObjectURL(blob){download=blob;return 'blob:mock';}},
  });
  getElementById('copy').click();
  return download.text();
}

test('只收进度副本，二次打开勾选或撤销后再保存，保留首次导出状态和修订编号', async () => {
  const source = fixture();
  await assert.rejects(read(file(source)), /最初的剪辑修改单/);
  const copy = await saveCopy(source,[false,true]);
  const first = await read(file(copy));
  assert.equal(first.legacy,false);
  assert.equal(first.video.name,'示例 & 山野.mp4');
  assert.equal(first.video.fingerprint,'b'.repeat(64));
  assert.ok(Date.parse(first.returnedAt));
  assert.equal(first.rows[0].id,'A');
  assert.equal(first.rows[0].done,true);
  assert.equal(first.rows[1].revision,'v3');
  assert.equal(first.rows[1].done,true);
  assert.equal(first.rows[1].initialDone,false);
  assert.equal(first.rows[1].text,'调整</script>声音');
  assert.equal(first.rows[1].end,30.002);
  const again = await read(file(await saveCopy(copy,[true,false])));
  assert.equal(again.rows[1].done,false);
  assert.equal(again.rows[1].initialDone,false);
  assert.equal(again.exportedAt,first.exportedAt);
});

test('不执行 HTML 脚本，不回传新增字段或剪辑师伪造的导演决定', async () => {
  const src = await saveCopy(fixture(),[true,true]);
  const raw = src.match(packetTag)[1];
  const data = JSON.parse(raw);
  data.rows[1].decision = 'approved';
  data.rows[1].markup = {base:'秘密'};
  data.video.path = '/local/path';
  const source = src.replace(raw,()=>JSON.stringify(data).replaceAll('<','\\u003c'))
    .replace('<body>','<body><img src="https://example.invalid/p"><script>throw "不应执行"</script>');
  const result = await read(file(source));
  assert.ok(!('decision' in result.rows[1]));
  assert.ok(!('markup' in result.rows[1]));
  assert.ok(!('path' in result.video));
});

test('拒绝超限、截断、重复编号、重复元数据、伪造时间码及无效状态，不降级为旧版', async () => {
  const source = await saveCopy(fixture(),[true,false]);
  const raw = source.match(packetTag)[1];
  for (const edit of [
    data => { data.version = 8; }, data => { data.rows.pop();data.rows.push(data.rows[0]); },
    data => { data.rows[1].revision = ''; }, data => { data.rows[0].start = -1; },
    data => { data.rows[0].end = 60; }, data => { data.rows[0].done = 'false'; },
    data => { data.rows[0].initialDone = null; }, data => { data.rows.length = 5001; },
    data => { data.video.duration=0; }, data => { data.video.fingerprint='abc'; },
    data => { data.returnedAt='2026-02-31T18:27:11.000Z'; },
  ]) {
    const value = JSON.parse(raw);
    edit(value);
    await assert.rejects(read(file(source.replace(raw,()=>JSON.stringify(value).replaceAll('<','\\u003c')))));
  }
  await assert.rejects(read({size:129*1024*1024}),/128 MB/);
  await assert.rejects(read(file(source,'给导演.pdf')),/HTML/);
  await assert.rejects(read(file(source.slice(0,-25))),/完整/);
  await assert.rejects(read(file(source.replace(packetTag,''))));
  await assert.rejects(read(file(source.replace(packetTag,'$&$&'))));
  await assert.rejects(read(file(source.replace(raw,'{malformed'))));
});

function legacy(copy, checked) {
  return '<!doctype html><html><body>剪辑修改单' +
    '<input type="file" id="clip" data-size="880717" data-duration="48" hidden' + (copy?'=""':'') + '>' +
    '<button id="copy">保存进度副本</button><span id="filename">山 &amp; 野.mp4</span>' +
    '<span>导出　2026.12.30   18:24</span><progress id="meter" max="1" value="'+(checked?'1':'0')+'"></progress>' +
    '<section aria-label="修改意见"><article class="note" data-status="'+(checked?'done':'open')+'" data-initial="open">' +
    '<button type="button" class="time" data-time="12" title="选择本机原片后定位此处"><svg><path d="M0 0"></path></svg>00:12.000 – 00:17.600</button>' +
    '<span class="category">声音</span><label class="done"><input type="checkbox" class="interactive"'+(checked?' checked=""':'')+'></label>' +
    '<p class="comment">压低 &lt;风声&gt; 与 “脚步”</p></article></section></body></html>';
}

test('旧版回传兼容文字转义、时间段、类别以及未改变勾选状态的进度副本', async () => {
  for (const checked of [true,false]) {
    const result = await read(file(legacy(true,checked),'旧进度.htm'));
    assert.equal(result.legacy,true);
    assert.equal(result.video.name,'山 & 野.mp4');
    assert.equal(result.rows[0].text,'压低 <风声> 与 “脚步”');
    assert.equal(result.rows[0].category,'声音');
    assert.equal(result.rows[0].done,checked);
    assert.equal(result.rows[0].end,17.6);
    assert.equal(result.rows[0].id,'');
    assert.ok(Date.parse(result.exportedAt));
  }
  await assert.rejects(read(file(legacy(false,false))),/最初的剪辑修改单/);
  await assert.rejects(read(file(legacy(true,true).replace('checked=""',''))));
});
