import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto} from 'node:crypto';

const window = {};
runInNewContext(readFileSync(new URL('../review-state.js', import.meta.url), 'utf8'), {window, crypto:webcrypto});
const {revision,stage,plan,merge,decide,manual} = window.ReviewState;
const earlier = '2026-12-01T10:02:03.000Z';
const later = '2026-12-02T13:14:15.000Z';

function entry(id, fields = {}) {
  return {id, start:5.204, end:null, text:'片尾字幕保留一秒', category:'字幕', status:'open',
    image:'仅本地的标注图', markup:{base:'不共享的底图'}, references:[{src:'本地参考'}],
    updatedAt:earlier, ...fields};
}

function local(...notes) {
  return {key:'local:clip', media:{name:'短片 · V3.mp4', size:40000, duration:36.8,
    fingerprint:'8'.repeat(64), demo:false}, notes};
}

function reply(record, legacy = false) {
  const {name,size,duration,fingerprint,demo} = record.media;
  return {legacy, video:{name,size,duration,fingerprint:legacy?null:fingerprint,isExample:!legacy && demo},
    exportedAt:earlier, returnedAt:legacy?'':later, rows:record.notes.map(note=>({
      id:legacy?'':note.id, revision:legacy?'':revision(note), start:note.start, end:note.end,
      text:note.text, category:note.category, done:true, initialDone:note.status === 'done',
    }))};
}

test('无副作用的预览与合并，按稳定编号匹配，保留原顺序及全部本机内容',()=>{
  const record=local(entry('a'),entry('b'),entry('c'),entry('d'));
  const sheet=reply(record);
  sheet.rows = [sheet.rows[2],sheet.rows[0],sheet.rows[1]];
  sheet.rows[2].done=false;
  Object.assign(sheet.rows[0],{decision:'approved',image:'不可写入',reason:'忽略',markup:{base:'替换'}});
  const before=structuredClone(record);
  const untouched=structuredClone(sheet);
  const preview=plan(record,sheet);
  assert.deepEqual([preview.matched,preview.updates,preview.skipped],[3,2,0]);
  assert.equal(preview.entries[0].note,record.notes[2]);
  const merged=merge(record,sheet);
  assert.deepEqual(merged.map(stage),['done','open','done','open']);
  assert.equal(merged[2].decision,'pending');
  assert.equal(merged[2].returnedAt,later);
  assert.ok(Number.isFinite(Date.parse(merged[2].importedAt)));
  assert.equal(merged[2].image,record.notes[2].image);
  assert.equal(merged[2].markup,record.notes[2].markup);
  assert.equal(merged[2].references,record.notes[2].references);
  assert.equal(merged[2].reason,undefined);
  assert.deepEqual(record,before);
  assert.deepEqual(sheet,untouched);
});

test('预览后重新核对，删改、新增、重复编号、撤回都不能覆盖其他意见',()=>{
  const record=local(entry('deleted'),entry('changed'),entry('copied'),entry('picked'),entry('done',{status:'done'}));
  const sheet=reply(record);
  assert.equal(plan(record,sheet).updates,4);
  record.notes.shift();
  record.notes[0].updatedAt=later;
  record.notes.push(entry('new'));
  sheet.rows.push({...sheet.rows[2],done:false});
  sheet.rows[4].done=false;
  const preview=plan(record,sheet);
  assert.deepEqual([preview.matched,preview.updates,preview.skipped],[2,1,4]);
  assert.deepEqual(preview.entries.map(e=>e.action),['skip','skip','skip','update','same','skip']);
  const next=merge(record,sheet);
  assert.deepEqual(next.map(stage),['open','open','done','done','open']);
  assert.equal(plan({...record,notes:next},sheet).updates,0);
  assert.deepEqual(merge({...record,notes:next},sheet),next);
});

test('同编号仍须核对原文、区间、分类和修订号，校准至毫秒',()=>{
  const record=local(entry('a',{end:7.03,revision:'r2'}));
  const sheet=reply(record);
  const source=sheet.rows[0];
  for (const edit of [{start:5.206},{end:7.1},{end:null},{start:NaN},{id:'b'},{revision:''},{revision:'r1'},
    {done:'true'},{text:'改为两秒'},{category:'美术'},{initialDone:true}]) {
    const planResult=plan(record,{...sheet,rows:[{...source,...edit}]});
    assert.equal(planResult.skipped,1,JSON.stringify(edit));
  }
  assert.equal(plan(record,{...sheet,rows:[{...source,start:5.2041,end:7.02999}]}).updates,1);
  record.notes.push(entry('a'));
  assert.equal(plan(record,sheet).skipped,1);
});

test('异片、损坏的回传和版本不符拒绝；演练与正式片不能混用',()=>{
  const record=local(entry('a'));
  const sheet=reply(record);
  for(const edit of [{name:'短片 · V4.mp4'},{size:54000},{duration:36.81},{duration:NaN},
    {fingerprint:'4'.repeat(64)},{fingerprint:null},{isExample:true}]) {
    assert.throws(()=>merge(record,{...sheet,video:{...sheet.video,...edit}}),/原片/);
  }
  assert.throws(()=>plan(null,sheet),/原片/);
  assert.throws(()=>merge(record,{...sheet,rows:[]}),/进度/);
  const demo={...record,key:'isolated-demo',media:{...record.media,demo:true,fingerprint:null}};
  assert.equal(plan(demo,reply(demo)).updates,1);
  assert.throws(()=>plan(demo,{...sheet,video:{...sheet.video,fingerprint:null}}),/原片/);
});

test('先退回再重交，旧轮次无权覆盖返修和通过；撤销也刷新修订号',()=>{
  const record=local(entry('a'));
  const first=reply(record);
  const [waiting]=merge(record,first);
  const returned=decide(waiting,'returned','  字幕再上移两行。  ');
  assert.equal(stage(returned),'returned');
  assert.equal(returned.status,'open');
  assert.equal(returned.reason,'字幕再上移两行。');
  assert.notEqual(revision(returned),revision(waiting));
  record.notes=[returned];
  assert.equal(plan(record,first).skipped,1);
  const second=reply(record);
  const [again]=merge(record,second);
  assert.equal(stage(again),'done');
  assert.equal(again.reason,returned.reason);
  assert.equal(stage(waiting),'done');
  const accepted=decide(again,'approved');
  record.notes=[accepted];
  assert.equal(stage(accepted),'approved');
  assert.equal(accepted.status,'done');
  assert.equal(plan(record,second).skipped,1);
  assert.equal(plan(record,reply(record)).updates,0);
  assert.equal(stage(manual(accepted)),'approved');
  assert.equal(stage(manual(returned)),'returned');
  for(const note of [accepted,returned]){
    const undone=decide(note,'pending');
    assert.equal(stage(undone),'done');
    assert.notEqual(revision(undone),revision(note));
    assert.equal(plan({...record,notes:[undone]},second).updates,0);
  }
});

test('手动记录修改不能代替复审，未修改不能直接通过，支持选填返修理由',()=>{
  const note=entry('a');
  assert.equal(revision({id:'a'}),'a');
  assert.equal(revision(note),earlier);
  assert.equal(revision({...note,revision:'override'}),'override');
  assert.throws(()=>decide(note,'approved'),/待复审/);
  const done=manual(note);
  assert.equal(stage(done),'done');
  assert.equal(done.decision,'pending');
  const reopened=manual(done);
  assert.equal(stage(reopened),'open');
  assert.notEqual(revision(done),revision(reopened));
  assert.equal(plan(local(reopened),reply(local(note))).updates,0);
  assert.equal(decide(done,'returned').reason,'');
  assert.throws(()=>decide(done,'returned','文'.repeat(501)),/500/);
  assert.throws(()=>decide(done,'illegal'),/待复审/);
});

test('兼容 0.2.0 同时间不同文字及分类；相同内容有歧义时整组跳过',()=>{
  const record=local(entry('a'),entry('b',{text:'延长片尾'}),entry('c',{category:'美术'}),entry('d',{end:9}));
  const sheet=reply(record,true);
  sheet.rows.reverse();
  assert.equal(plan(record,sheet).updates,4);
  record.notes.push(entry('e'));
  assert.deepEqual(merge(record,sheet).map(stage),['open','done','done','done','open']);
  sheet.rows.push({...sheet.rows[0]});
  assert.deepEqual(merge(record,sheet).map(stage),['open','done','done','open','open']);
  for(const edit of [{size:39000},{name:'其他视频.mp4'},{duration:37}]){
    assert.throws(()=>plan(record,{...sheet,video:{...sheet.video,...edit}}),/原片/);
  }
});

test('旧版纯截图、参考图和无文字占位，不能误更新导演已复审、换轮次的意见',()=>{
  const record=local(entry('a',{text:''}),entry('b',{text:'',start:7,image:null}),
    entry('c',{text:'',start:8,image:null,references:[]}),entry('d',{start:9}));
  const sheet=reply(record,true);
  sheet.rows[0].text=sheet.rows[1].text='请查看下方配图。';
  sheet.rows[2].text='未填写文字意见。';
  assert.equal(plan(record,sheet).updates,4);
  record.notes[0].decision='returned';
  record.notes[1].revision='another';
  record.notes[2].updatedAt=later;
  record.notes[3].decision='approved';
  assert.equal(plan(record,sheet).skipped,4);
});
