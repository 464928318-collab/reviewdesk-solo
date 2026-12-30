import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const html = source('public/index.html');
const main = source('desktop/main.cjs');
test('单独打包的页面包含可运行的离线组件和内置示例', () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 6);
  for (const [, code] of scripts) new Script(code);
  assert.match(html, /id="demo-video-data">[a-zA-Z0-9+/=]{100000,}</);
  assert.match(html, /id="open-manual"/);
  assert.match(html, /id="guide-frame"/);
  assert.doesNotMatch(html, /open-company|openCompany|desktopReview|公司版|@@BRAND_|\/\* [A-Z_]+ \*\//);
});
test('只用本地页面、内置素材和独立的桌面存储', () => {
  const ui = html + source('public/manual.html') + main + source('desktop/preload.cjs');
  assert.doesNotMatch(ui.replaceAll('http://www.w3.org/2000/svg', ''), /https?:\/\/|wss?:\/\/|openExternal|autoUpdater|account-preload/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /indexedDB.open\('reviewdesk-solo-v1'/);
  assert.match(main, /local\.reviewdesk\.solo/);
  assert.match(main, /setPath\('userData', storage\)/);
  assert.match(main, /setPath\('sessionData', storage\)/);
  assert.match(main, /fromPartition\('persist:reviewdesk-solo'\)/);
  assert.match(main, /onBeforeRequest/);
  assert.match(main, /sandbox: true, contextIsolation: true, nodeIntegration: false/);
});
