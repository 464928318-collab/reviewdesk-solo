import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { chapters } from '../manual/chapters.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url));
const html = read('public/manual.html').toString('utf8');

test('教程目录完整，入口不重复，正文与源稿一致', () => {
  const ids = chapters.map(c => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, ['start', 'files', 'player', 'notes', 'annotate', 'compare', 'export', 'share', 'receive', 'director', 'redo', 'keys']);
  assert.deepEqual([...html.matchAll(/<a href="#([^"]+)"/g)].map(m => m[1]), ids);
  assert.deepEqual([...html.matchAll(/<section id="([^"]+)"/g)].map(m => m[1]), ids);
  for (const c of chapters) {
    for (const value of [c.title, c.intro, c.tip, ...(c.steps || c.keys).flat()]) {
      assert.ok(html.includes(value), '缺少教程内容 ' + value);
    }
  }
  assert.match(html, /更多 → 图文使用教程/);
  assert.match(html, /导入旧版意见/);
  assert.match(html, /使用截图/);
  assert.doesNotMatch(html, /公司版|云端|https?:\/\/|登录|通讯录|成员分工|「仅待修改」/);
});

test('离线审片、交付、导入回传与导演复审的关键步骤可检索', () => {
  const expected = {
    start: ['更多 → 打开复审演练'],
    files: ['顺序连播', '重新选片'],
    player: ['音量', '原大', '悬停', '全片'],
    notes: ['4 张参考图', '草稿已保存', '已恢复草稿', '复制清单', '「全部」「待修改」「待复审」「返修」「通过」'],
    annotate: ['选择与移动', '马赛克笔', '0.1.0'],
    compare: ['记录对应位置', '导入旧版意见', '64 MB', '导入回传'],
    export: ['默认选中「PDF 图文清单」', '待修改和需返修', '仅需返修', '当前筛选结果', 'HTML 交互审片单', 'CSV 表格', 'JSON 意见包'],
    share: ['选择本机原片', '只看未完成', '保存进度副本', '修改进度.html', '另发修订片'],
    receive: ['一次只拖入一个 HTML', '导入回传', '确认导入', '已修改 · 待复审', '未勾选', '查看复审记录', '128 MB', '5000 条', '0.2.0', '唯一匹配'],
    director: ['逐条复审', '选择修订片', '原片时间码', '手动', '「通过」', '「打回」', '下一条待复审', '撤销判定'],
    redo: ['返修说明选填', '最多 500 字', '确认打回', '导出返修单', '默认选中「HTML 交互审片单」和「仅需返修」', '保存进度副本', '上一轮的进度副本不能覆盖'],
  };
  for (const [id, words] of Object.entries(expected)) {
    const section = html.split('<section id="' + id + '"')[1]?.split('</section>')[0];
    for (const word of words) assert.ok(section?.includes(word), '章节 ' + id + ' 缺少 ' + word);
  }
});

test('实录截图随包提供，文件和显示尺寸与源图相符', () => {
  const images = [...html.matchAll(/<img src="manual-images\/([\w-]+)\.png" alt="([^"]+)" width="(\d+)" height="(\d+)"/g)];
  assert.deepEqual(images.map(m => m[1]), ['overview', 'files', 'player', 'compose', 'annotate', 'compare', 'export', 'share', 'receive', 'director', 'redo']);
  for (const [, shot, caption, width, height] of images) {
    const data = read('public/manual-images/' + shot + '.png');
    assert.ok(data.equals(read('manual/shots/' + shot + '.png')));
    assert.equal(caption, chapters.find(c => c.shot === shot).caption);
    assert.equal(data.readUInt32BE(16), Number(width));
    assert.equal(data.readUInt32BE(20), Number(height));
    assert.ok(Number(width) >= 640 && Number(height) >= 360);
  }
});

test('搜索、章节切换、图片放大及关闭交互使用内置脚本', () => {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  new Script(script);
  assert.match(html, /id="find" type="search"/);
  assert.match(html, /id="lightbox"/);
  assert.match(script, /addEventListener\('input', filter\)/);
  assert.match(script, /section\.scrollIntoView/);
  assert.match(script, /photo\.showModal\(\)/);
  assert.match(script, /'Escape'/);
  assert.match(script, /offline-manual-close/);
});
