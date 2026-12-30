import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const window = {};
runInNewContext(readFileSync(new URL('../playback.js',import.meta.url),'utf8'), { window });
const { volumeController, geometry, wheelWindow, stamp } = window.OfflinePlayback;
const closeTo = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-8);

test('音量拖到零后恢复拖动前音量，关窗再开仍能恢复', () => {
  const memory = new Map();
  const storage = { getItem:key => memory.get(key), setItem:(key,value) => memory.set(key,value) };
  const video = { volume:1, muted:false };
  const first = volumeController(video,storage);
  first.set(67);
  first.set(12,.67,false);
  first.set(0,.67);
  assert.equal(first.percent(),0);
  const reopened = { volume:1, muted:false };
  const second = volumeController(reopened,storage);
  assert.equal(reopened.muted,true);
  second.toggle();
  assert.equal(second.percent(),67);
  assert.equal(reopened.volume,.67);
  second.set(225);
  assert.equal(second.percent(),100);
  second.set(Number.NaN);
  assert.equal(second.percent(),100);
});

test('偏好存储不可用时仍能静音和调节', () => {
  const denied = () => { throw Error('blocked'); };
  const video = {volume:.32,muted:false};
  const controls = volumeController(video,{getItem:denied,setItem:denied});
  controls.toggle();
  assert.equal(controls.percent(),0);
  controls.set(57);
  assert.equal(controls.percent(),57);
});

test('缩放锚定光标下的时间，触控板横滚和 Shift 滚轮平移并限制在片内', () => {
  const state = {duration:60,start:0,span:60};
  const zoom = wheelWindow(state,450,600,0,-180,false);
  assert.equal(zoom.span,30);
  closeTo(zoom.start + .75 * zoom.span,45);
  const next = {...state, ...zoom};
  closeTo(wheelWindow(next,0,600,50,0,false).start,25);
  closeTo(wheelWindow(next,0,600,0,50,true).start,25);
  assert.equal(wheelWindow(next,0,600,800,0,false).start,30);
  assert.equal(wheelWindow(next,0,600,0,-900,true).start,0);
  assert.equal(wheelWindow(next,450,600,0,180,false).span,60);
  assert.equal(wheelWindow({ duration:.8,start:0,span:.8 },100,600,0,-180,false).span,.8);
});

test('画面放大能查看边缘，无黑边越界，竖片和原大模式按源尺寸计算', () => {
  const fit = geometry(960,540,1920,1080,'1');
  assert.equal(fit.scale,1);
  assert.equal(fit.limitY,0);
  const original = geometry(960,540,1920,1080,'native');
  assert.equal(original.scale,2);
  assert.equal(original.limitX,480);
  assert.equal(original.limitY,270);
  const tall = geometry(960,540,1080,1920,'2');
  assert.equal(tall.limitX,0);
  assert.equal(tall.limitY,270);
  assert.equal(geometry(0,0,0,0,'native').scale,1);
});

test('预览时间码在分钟和小时处正确进位', () => {
  assert.equal(stamp(0),'00:00.000');
  assert.equal(stamp(59.9999),'01:00.000');
  assert.equal(stamp(3600.042),'01:00:00.042');
});
