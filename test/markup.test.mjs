import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Keep the desktop API limited to open(), exposing only the geometry here.
const source = readFileSync(new URL('../screenshot.js', import.meta.url), 'utf8');
const window = {};
runInNewContext(source.replace('window.OfflineScreenshot = { open }',
  'window.OfflineScreenshot = { handles, textLayout, hitMark, transformMark, markHistory, paintMark }'), {window});
const {handles, textLayout, hitMark, transformMark, markHistory, paintMark} = window.OfflineScreenshot;
const ctx = {
  canvas: {width: 960, height: 540},
  measureText(text) {return {width: Array.from(text).length * 26};},
};
const point = (x,y) => ({x,y});
const plain = object => JSON.parse(JSON.stringify(object));

test('缩放反向拖出的方框时保持对角固定，移出边界时保留整块形状', () => {
  const mark = {tool:'box', start:point(90,100), end:point(20,30)};
  const changed = transformMark(ctx, mark, point(20,30), point(10,15), 'nw');
  assert.deepEqual(plain(changed.end), point(10,15));
  assert.deepEqual(plain(changed.start), mark.start);
  const moved = transformMark(ctx, changed, point(20,20), point(-200,800));
  assert.deepEqual(plain(moved.end), point(0,455));
  assert.deepEqual(plain(moved.start), point(80,540));
  assert.deepEqual(mark.end, point(20,30));
});

test('可选中箭头端点、空心圆内的箭头和圆内空白处', () => {
  const arrow = {tool:'arrow',start:point(55,60),end:point(105,60)};
  const ellipse = {tool:'ellipse',start:point(20,20),end:point(140,100)};
  const marks = [arrow,ellipse];
  assert.deepEqual(plain(hitMark(ctx, marks, point(104,60), 5, 0)), {index:0,handle:'end'});
  assert.equal(hitMark(ctx, marks, point(75,60), 5, 1, true).index, 0);
  assert.equal(hitMark(ctx, marks, point(75,76), 5, -1, true).index, 1);
  assert.equal(hitMark(ctx, marks, point(75,76), 5), null);
  const changed = transformMark(ctx, arrow, arrow.end, point(120,80), 'end');
  assert.deepEqual(plain(changed.end), point(120,80));
  assert.deepEqual(plain(changed.start), arrow.start);
});

test('画笔与马赛克笔缩放保持每个笔迹点的位置关系', () => {
  const points = [point(10,10),point(30,50),point(50,20)];
  for (const tool of ['pen','mosaic-brush']) {
    const mark = {tool, points, start:points[0], end:points.at(-1)};
    assert.equal(handles(ctx,mark).length,4);
    const scaled = transformMark(ctx, mark, point(50,50), point(90,90), 'se');
    assert.deepEqual(plain(scaled.points), [point(10,10),point(50,90),point(90,30)]);
    assert.equal(hitMark(ctx, [scaled], point(30,50), 3).index, 0);
    const moved = transformMark(ctx, mark, point(30,50), point(-55,-20));
    assert.deepEqual(plain(moved.points), [point(0,0),point(20,40),point(40,10)]);
  }
});

test('多行文字靠边放置时可见，控制点可以调字号', () => {
  const text = {tool:'text', start:point(960,540), text:'标题向左移\n留白'};
  const layout = textLayout(ctx, text);
  assert.ok(layout.x + layout.width <= 960);
  assert.ok(layout.y + layout.height <= 540);
  assert.equal(layout.lines.length, 2);
  const grip = handles(ctx,text)[0];
  const larger = transformMark(ctx, text, grip, point(grip.x + 8,grip.y + 19), 'se');
  assert.ok(larger.fontSize > layout.fontSize);
  const rendered = [];
  paintMark({...ctx,save(){},restore(){},strokeText(){},fillText(...args){rendered.push(args);}}, text);
  assert.deepEqual(rendered.map(([line]) => line), ['标题向左移','留白']);
  assert.ok(rendered[0][2] < rendered[1][2]);
});

test('修改样式、整笔删除、清空都可撤销；新操作后不重做过期分支', () => {
  const marks = [{tool:'box', color:'red'}];
  const steps = markHistory(marks);
  steps.record();
  marks[0] = {...marks[0], color:'white', weight:1.85};
  steps.record();
  marks.splice(0,1);
  assert.equal(marks.length,0);
  steps.undo();
  assert.equal(marks[0].weight,1.85);
  steps.undo();
  assert.equal(marks[0].color,'red');
  steps.redo();
  assert.equal(marks[0].color,'white');
  steps.record();
  marks.push({tool:'pen'});
  assert.equal(steps.canRedo,false);
  steps.record();
  marks.length = 0;
  steps.undo();
  assert.equal(marks.length,2);
});
