'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, screen, clipboard, shell } = require('electron');
const { randomUUID } = require('node:crypto');
const { mkdirSync } = require('node:fs');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const name = '准备上传·离线版';
const appID = 'local.reviewdesk.solo';
const scheme = 'reviewsolo';
const home = scheme + '://app/';
const storage = path.join(app.getPath('appData'), appID);
app.setName(name);
mkdirSync(storage, { recursive: true });
app.setPath('userData', storage);
app.setPath('sessionData', storage);
app.setAppLogsPath(path.join(storage, 'logs'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('lang', 'zh-CN');
protocol.registerSchemesAsPrivileged([{
  scheme, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
}]);

const pages = new Map([
  ['/', 'index.html'], ['/manual.html', 'manual.html'],
  ...['overview', 'compose', 'annotate', 'compare', 'export', 'share', 'files', 'player', 'receive', 'director', 'redo'].map(key => {
    const file = 'manual-images/' + key + '.png';
    return ['/' + file, file];
  }),
]);
let win;
let offline;
function configureOfflineSession() {
  offline = session.fromPartition('persist:reviewdesk-solo');
  offline.protocol.handle(scheme, async request => {
    const url = new URL(request.url);
    const file = pages.get(url.pathname);
    if (url.host !== 'app' || !file || request.method !== 'GET') return new Response('', { status: 404 });
    try {
      const bytes = await readFile(path.join(__dirname, 'public', file));
      return new Response(bytes, { headers: {
        'Content-Type': file.endsWith('.png') ? 'image/png' : 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      } });
    } catch { return new Response('无法打开本地资源。', { status: 500 }); }
  });
  offline.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: ![scheme + '://app/', 'data:', 'blob:', 'about:blank'].some(prefix => details.url.startsWith(prefix)) });
  });
  offline.setPermissionCheckHandler((_contents, permission) => permission === 'fullscreen');
  offline.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'fullscreen'));
  offline.on('will-download', event => event.preventDefault());
}

// This in-memory session has no preload, disk cache or access to the app session.
// Each print window receives a single document, never a path supplied by the renderer.
const printJobs = new Map();
let printer;
function printSession() {
  if (printer) return printer;
  printer = session.fromPartition('reviewdesk-print', { cache: false });
  printer.protocol.handle(scheme, request => {
    if (request.method !== 'GET' || !printJobs.has(request.url)) return new Response('', { status: 404 });
    return new Response(printJobs.get(request.url), { headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
    } });
  });
  printer.webRequest.onBeforeRequest((details, callback) => {
    const permit = (details.resourceType === 'mainFrame' && printJobs.has(details.url)) ||
      (details.resourceType === 'image' && details.url.startsWith('data:image/'));
    callback({ cancel: !permit });
  });
  printer.setPermissionCheckHandler(() => false);
  printer.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  printer.on('will-download', event => event.preventDefault());
  return printer;
}

async function printReview(html) {
  const url = scheme + '://print/' + randomUUID() + '.html';
  const preview = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true,
    webPreferences: {
      session: printSession(), javascript: false, sandbox: true, contextIsolation: true,
      nodeIntegration: false, webSecurity: true, spellcheck: false, devTools: false, webviewTag: false,
    },
  });
  try {
    printJobs.set(url, html);
    preview.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    preview.webContents.on('will-navigate', event => event.preventDefault());
    await preview.loadURL(url);
    return await preview.webContents.printToPDF({
      printBackground: true, preferCSSPageSize: true, pageSize: 'A4',
    });
  } finally {
    printJobs.delete(url);
    if (!preview.isDestroyed()) preview.destroy();
  }
}

const formats = new Map([
  ['pdf', '剪辑修改单 PDF'], ['html', '交互修改单 HTML'],
  ['csv', '文字清单 CSV'], ['json', '审阅意见 JSON'],
]);
function fromMainPage(event) {
  return win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && event.senderFrame?.url === home;
}

ipcMain.handle('copy-review', (event, text) => {
  if (!fromMainPage(event) || typeof text !== 'string' || !text.length) throw new Error('无法复制。');
  clipboard.writeText(text);
  return true;
});

let lastExport;
ipcMain.handle('reveal-review', event => {
  if (!fromMainPage(event) || !lastExport) return false;
  shell.showItemInFolder(lastExport);
  return true;
});

ipcMain.handle('save-review', async (event, filename, text, type = 'json') => {
  if (!fromMainPage(event) || typeof filename !== 'string' || typeof text !== 'string' ||
      !text.length || !formats.has(type) || path.extname(filename).toLowerCase() !== '.' + type) {
    throw new Error('无法导出。');
  }
  const base = filename.slice(0, -(type.length + 1)).replace(/[\\/:*\x00-\x1f]/g, '_').slice(0, 72) || '审阅意见';
  const selected = await dialog.showSaveDialog(win, {
    title: '导出' + formats.get(type),
    defaultPath: path.join(app.getPath('downloads'), base + '.' + type),
    filters: [{ name: formats.get(type), extensions: [type] }],
    buttonLabel: '导出', properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
  if (selected.canceled || !selected.filePath) return false;
  if (path.extname(selected.filePath).toLowerCase() !== '.' + type) {
    throw new Error('请使用 .' + type + ' 扩展名。');
  }
  const data = type === 'pdf' ? await printReview(text) : text;
  await writeFile(selected.filePath, data, { mode: 0o600 });
  lastExport = selected.filePath;
  return true;
});

function openWindow() {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(width, 1510), height: Math.min(height, 945),
    minWidth: 800, minHeight: 540, backgroundColor: '#151919',
    title: name, show: false, autoHideMenuBar: true,
    webPreferences: {
      session: offline, preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      spellcheck: false, webviewTag: false, devTools: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-frame-navigate', (event, details) => {
    const url = typeof details === 'string' ? details : (details?.url ?? event.url);
    if (url !== home + 'manual.html') event.preventDefault();
  });
  win.webContents.on('will-prevent-unload', event => {
    const discard = dialog.showMessageBoxSync(win, {
      type: 'question', message: '这条意见还没保存，要放弃编辑并退出吗？',
      buttons: ['继续编辑', '放弃并退出'], defaultId: 0, cancelId: 0,
    });
    if (discard === 1) event.preventDefault();
  });
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => { win = undefined; });
  win.loadURL(home).catch(() => dialog.showErrorBox(name, '无法载入离线界面，请检查应用文件是否完整。'));
}
function clickControl(id) {
  return () => {
    if (!win) return;
    void win.webContents.executeJavaScript(
      "if(!document.querySelector('dialog[open]')) document.getElementById(" + JSON.stringify(id) + ")?.click()", true
    ).catch(() => {});
  };
}
function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: name, submenu: [
      { label: '关于' + name, role: 'about' }, { type: 'separator' },
      { label: '隐藏' + name, role: 'hide' }, { label: '隐藏其他应用', role: 'hideOthers' },
      { label: '显示全部', role: 'unhide' }, { type: 'separator' }, { label: '退出' + name, role: 'quit' },
    ] },
    { label: '文件', submenu: [
      { label: '打开本地视频…', accelerator: 'Command+O', click: clickControl('open-video') },
      { label: '打开示例视频', click: clickControl('open-demo') },
      { label: '导出意见…', accelerator: 'Command+Shift+E', click: clickControl('export') },
      { type: 'separator' }, { label: '关闭窗口', role: 'close' },
    ] },
    { label: '编辑', submenu: [
      { label: '撤销', role: 'undo' }, { label: '重做', role: 'redo' }, { type: 'separator' },
      { label: '剪切', role: 'cut' }, { label: '拷贝', role: 'copy' },
      { label: '粘贴', role: 'paste' }, { label: '全选', role: 'selectAll' },
    ] },
    { label: '窗口', submenu: [
      { label: '最小化', role: 'minimize' }, { label: '缩放', role: 'zoom' },
      { label: '切换全屏', role: 'togglefullscreen' },
    ] },
    { label: '帮助', submenu: [
      { label: '图文使用教程', click: clickControl('open-manual') },
      { label: '快捷键', click: clickControl('keys') },
    ] },
  ]));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (app.isReady() && offline) openWindow(); });
  app.whenReady().then(() => {
    configureOfflineSession();
    installMenu();
    openWindow();
    app.on('activate', openWindow);
  });
  app.on('window-all-closed', () => app.quit());
}
