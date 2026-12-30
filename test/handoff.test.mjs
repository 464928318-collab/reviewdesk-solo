import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext, Script } from 'node:vm';
import path from 'node:path';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = read('handoff.js');
const window = {};
runInNewContext(source, { window, atob });
const send = window.OfflineHandoff;
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScYp6tHAAAAAElFTkSuQmCC';

function fixture() {
  return {
    format: 'offline-video-review',
    title: '夏日｜修改版', author: '演示导演',
    exportedAt: '2026-12-23T00:00:00Z',
    video: { name: '山野之间.mp4', size: 290000, duration: 4000, fingerprint: 'private-test-only', path: '/never/embed' },
    notes: [
      { start: 3603.202, end: null, text: '片尾停一秒。', category: '剪辑', status: 'done' },
      { start: 2.005, end: 18.75, text: '压低风声。', category: '声音', status: 'partial',
        annotatedImage: image, references: [{ name: '参考样式.png', src: image }] },
    ],
  };
}

test('修改单无需脚本即可阅读，按时间排序并完整带上文字、标注图和参考图', () => {
  const review = fixture();
  const html = send.html(review);
  const staticPart = html.split('<script>')[0];
  assert.ok(staticPart.indexOf('压低风声。') < staticPart.indexOf('片尾停一秒。'));
  for (const term of ['剪辑修改单', '演示导演', '山野之间.mp4', '00:02.005 – 00:18.750', '01:00:03.202',
    '部分完成', '已修改', '参考样式.png', '标注截图', '声音', '剪辑']) {
    assert.ok(staticPart.includes(term), term);
  }
  assert.equal(staticPart.split(image).length - 1, 2);
  assert.equal(review.notes[0].start, 3603.202);
  assert.match(staticPart, /@page \{size:A4/);
  assert.match(staticPart, /@media print/);
  assert.doesNotMatch(html, /private-test-only|never\/embed|data:video|https?:\/\/|fetch\(|XMLHttpRequest|WebSocket/);
  assert.match(staticPart, /connect-src 'none'/);
});

test('HTML 交互脚本可单独执行，嵌入应用主页面时不会提前闭合脚本', () => {
  assert.doesNotMatch(source, /<\/script\s*>/i);
  const html = send.html(fixture());
  const scripts = [...html.matchAll(/<script>([\s\S]+?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  new Script(scripts[0][1]);
  for (const id of ['player', 'clip', 'copy', 'query', 'unfinished', 'print', 'gallery']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
});

test('只接受本地图片，用户内容不会注入标签或脚本，缺图有提示', () => {
  const review = fixture();
  const unsafe = '</script><img src=x onerror="alert(1)">';
  review.title = review.author = review.video.name = unsafe;
  review.notes = [{ start: 1, status: 'constructor', text: unsafe, category: unsafe, annotatedImage: 'https://example.invalid/photo.png',
    references: [{ name: unsafe, src: image }, { src: 'data:image/svg+xml;base64,PHN2Zy8+' },
      { src: 'data:image/png;base64,PHNjcmlwdD4=' }, { src: image + '"><script>' }] }];
  const html = send.html(review);
  assert.doesNotMatch(html, /<img src=x|https?:\/\/|data:image\/svg\+xml|PHNjcmlwdD4=/);
  assert.match(html, /&lt;\/script&gt;&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /有 4 张图片无法显示/);
  assert.equal(html.split('<script>').length, 2);
  assert.match(html, /data-status="open"/);
});

test('CSV 可在表格软件打开，保留中文、双引号、逗号，防止公式注入', () => {
  const review = fixture();
  const csv = send.csv(review);
  assert.ok(csv.startsWith('\ufeff"序号"'));
  assert.match(csv, /"00:02\.005","00:18\.750","声音","压低风声。","部分完成","演示导演","有","参考样式\.png"/);
  assert.doesNotMatch(csv, /data:image|private-test-only/);
  for (const prefix of ['=', '+', '-', '@', '＝', '＋', '－', '＠', '  =', '\ufeff=', '\t=']) {
    const value = prefix + 'cmd,"引号"\n换行';
    review.notes = [{ start: 0, text: value }];
    const output = send.csv(review);
    assert.ok(output.includes('"\'' + prefix.replace('\t', ' ') + 'cmd,""引号"" 换行"'));
    assert.equal(output.split('\r\n').length, 3);
  }
});

test('导出时拒绝无效时间范围', () => {
  for (const format of ['html', 'csv']) {
    for (const row of [{ start: 3, end: 2 }, { start: -1 }, { start: NaN }, { start: 0, end: Infinity }]) {
      assert.throws(() => send[format]({ notes: [row] }), /时间码/);
    }
  }
});

// Exercise the desktop IPC boundary without opening a window, writing files or changing the clipboard.
function desktop() {
  const handlers = new Map();
  const log = { writes: [], copies: [], dialogs: [], destroyed: 0 };
  const win = { webContents: { mainFrame: { url: 'reviewsolo://app/' } }, isDestroyed: () => false };
  const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
  const printer = {
    protocol: { handle: (_scheme, fn) => { log.protocol = fn; } },
    webRequest: { onBeforeRequest: fn => { log.filter = fn; } },
    setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {},
  };
  const electron = {
    app: {
      setName() {}, getPath: () => '/mock', setPath() {}, setAppLogsPath() {},
      commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => false, quit() {},
    },
    protocol: { registerSchemesAsPrivileged() {} },
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    session: { fromPartition: name => {
      assert.ok(!name.startsWith('persist:'));
      return printer;
    } },
    dialog: { showSaveDialog: async (_win, options) => {
      log.dialogs.push(options);
      return log.choice ?? { filePath: options.defaultPath };
    } },
    clipboard: { writeText: text => log.copies.push(text) },
    BrowserWindow: class {
      constructor({ webPreferences }) {
        assert.equal(webPreferences.javascript, false);
        assert.equal(webPreferences.preload, undefined);
        assert.equal(webPreferences.sandbox, true);
        this.webContents = {
          setWindowOpenHandler() {}, on() {},
          printToPDF: async options => {
            assert.ok(options.preferCSSPageSize && options.printBackground);
            if (log.fail) throw Error('测试异常');
            return Buffer.from('%PDF');
          },
        };
      }
      async loadURL(url) {
        log.url = url;
        const response = await log.protocol({ method: 'GET', url });
        assert.match(response.headers.get('Content-Security-Policy'), /script-src 'none'/);
        log.page = await response.text();
      }
      isDestroyed() { return false; }
      destroy() { log.destroyed++; }
    },
  };
  const mocks = {
    electron, 'node:path': path, 'node:crypto': { randomUUID: () => 'sample' },
    'node:fs': { mkdirSync() {} },
    'node:fs/promises': { writeFile: async (...args) => log.writes.push(args) },
  };
  runInNewContext(read('desktop/main.cjs') + '\nwin = testWindow;', {
    require: name => mocks[name], testWindow: win, Response, URL,
  });
  return { event, log, save: handlers.get('save-review'), copy: handlers.get('copy-review') };
}

test('原生保存与复制只允许主页面，禁止不匹配后缀，取消时不写入', async () => {
  const { event, log, save, copy } = desktop();
  const iframe = { ...event, senderFrame: { url: 'reviewsolo://app/' } };
  assert.throws(() => copy(iframe, '内容'));
  assert.equal(copy(event, '文字'), true);
  assert.deepEqual(log.copies, ['文字']);
  await assert.rejects(save(iframe, 'x.html', '内容', 'html'));
  await assert.rejects(save(event, 'x.json', '内容', 'html'));
  await assert.rejects(save(event, 'x.exe', '内容', 'exe'));
  assert.equal(log.dialogs.length, 0);
  log.choice = { canceled: true };
  assert.equal(await save(event, 'x.pdf', '内容', 'pdf'), false);
  log.choice = { filePath: '/mock/x.html' };
  await assert.rejects(save(event, 'x.pdf', '内容', 'pdf'));
  assert.equal(log.writes.length, 0);
  assert.equal(log.destroyed, 0);
  log.choice = undefined;
  for (const type of ['csv', 'html', 'json']) {
    assert.equal(await save(event, '修改意见.' + type, type, type), true);
    assert.equal(log.writes.at(-1)[1], type);
  }
});

test('PDF 文档只在隔离会话中短暂存在，异常时也清理', async () => {
  const { event, log, save } = desktop();
  const html = send.html(fixture());
  assert.equal(await save(event, '审片.pdf', html, 'pdf'), true);
  assert.equal(log.writes[0][1].toString(), '%PDF');
  assert.equal(log.page, html);
  assert.equal(log.destroyed, 1);
  const request = { method: 'GET', url: log.url };
  assert.equal((await log.protocol(request)).status, 404);
  log.filter({ resourceType: 'image', url: 'https://example.invalid/photo.png' }, value => assert.ok(value.cancel));
  log.fail = true;
  await assert.rejects(save(event, '再次导出.pdf', html, 'pdf'), /测试异常/);
  assert.equal((await log.protocol(request)).status, 404);
  assert.equal(log.destroyed, 2);
  assert.equal(log.writes.length, 1);
});


test('导演已通过的行不能再勾选，返修行保留原因，剪辑师可重新勾选', () => {
  const review = fixture();
  review.notes[0].decision = 'approved';
  review.notes[1].decision = 'returned';
  review.notes[1].reason = '请再压低 <2dB> & 试听。';
  const html = send.html(review);
  assert.match(html, /data-decision="approved"[^]*?disabled checked><span>导演已通过/);
  assert.match(html, /data-decision="returned"[^]*?<strong>需返修<\/strong><span>请再压低 &lt;2dB&gt; &amp; 试听。/);
  assert.equal(html.match(/<input [^>]*disabled/g).length, 1);
  const csv = send.csv(review);
  assert.match(csv, /"导演复审","返修说明"/);
  assert.match(csv, /"需返修","请再压低 <2dB> & 试听。"/);
  assert.match(csv, /"导演已通过",""/);
});

test('机器数据按时间排序且不含底图、审片人决定、返修原因或文件路径', () => {
  const review = fixture();
  review.notes[0].id = 'last';
  review.notes[0].revision = 'v2';
  review.notes[0].markup = {base:'秘密图层'};
  review.notes[1].id = 'first';
  review.notes[1].revision = 'v1';
  review.notes[1].decision = 'returned';
  review.notes[1].reason = '新的返修原因';
  review.notes[1].text = '</script><span>文字';
  const html = send.html(review);
  const raw = html.match(/<script id="review-progress" type="application\/json">([^<]+)<\/script>/)[1];
  const data = JSON.parse(raw);
  assert.deepEqual(data.rows.map(r => [r.id, r.revision]), [['first','v1'],['last','v2']]);
  assert.equal(data.rows[0].text, review.notes[1].text);
  assert.doesNotMatch(raw, /秘密图层|never\/embed|decision|新的返修原因|data:image|private-test-only/);
  assert.doesNotMatch(html, /秘密图层|<span>文字/);
});
