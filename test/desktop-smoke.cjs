// Loaded only by the disposable QA copy created in test/smoke-mac.py.
'use strict';
const { app, dialog, BrowserWindow } = require('electron');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const qa = app.getPath('userData');
const output = ext => path.join(qa, '审阅意见.' + ext);
const firstReply = path.join(qa, '第一轮修改进度.html');
const rework = path.join(qa, '仅需返修.html');
const secondReply = path.join(qa, '第二轮修改进度.html');
const reason = '这一段请把风声再压低 3 dB，保留脚步声。';
const secondLaunch = fs.existsSync(output('json'));
const watchdog = setTimeout(() => { console.error('启动测试超时'); app.exit(1); }, 70000);
dialog.showErrorBox = (title, reason) => { console.error(title, reason); app.exit(1); };

// All fixtures are generated inside the disposable renderer from the bundled demo.
function installFixtures() {
  window.el = id => document.getElementById(id);
  window.pick = selector => document.querySelector(selector);
  window.press = id => el(id).click();
  window.change = (id, value, type = 'change') => {
    const node = el(id);
    node.value = value;
    node.dispatchEvent(new Event(type, { bubbles: true }));
  };
  window.insertFiles = (id, ...files) => {
    const dt = new DataTransfer();
    for (const file of files) dt.items.add(file);
    el(id).files = dt.files;
    el(id).dispatchEvent(new Event('change', { bubbles: true }));
  };
  window.dropProgress = (text, name) => {
    const files = new DataTransfer();
    files.items.add(new File([text], name, { type: 'text/html' }));
    for (const type of ['dragenter', 'dragover', 'drop']) {
      el('workspace').dispatchEvent(new DragEvent(type, {
        dataTransfer: files, cancelable: true, bubbles: true,
      }));
    }
  };
  const bytes = Uint8Array.from(atob(el('demo-video-data').textContent.trim()), c => c.charCodeAt(0));
  window.clip = name => new File([bytes], name, { type: 'video/mp4', lastModified: 123456789 });
  window.addReference = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 156;
    canvas.height = 88;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#7adbc4';
    ctx.fillRect(0, 0, 156, 88);
    ctx.fillStyle = '#16423a';
    ctx.fillRect(25, 14, 106, 60);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    insertFiles('reference-input', new File([blob], '参考构图.png', { type: 'image/png' }));
  };
  window.drawArrow = () => {
    const canvas = pick('.shot-editor[open] canvas');
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) throw Error('截图画布不可见');
    const pointer = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, isPrimary: true, pointerId: 41, pointerType: 'mouse',
      button: 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX: box.left + box.width * x, clientY: box.top + box.height * y,
    }));
    // Synthetic events have no native pointer ID for capture. All three events target this canvas.
    canvas.setPointerCapture = () => {};
    try {
      pick('.shot-editor [data-tool="arrow"]').click();
      pointer('pointerdown', .72, .27);
      pointer('pointermove', .56, .43);
      pointer('pointerup', .43, .59);
    } finally {
      delete canvas.setPointerCapture;
    }
  };
  window.storedNote = async () => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await read(indexedDB.open('reviewdesk-solo-v1'));
    try {
      const records = await read(db.transaction('review').objectStore('review').getAll());
      return records.find(record => record.media?.name === '本地试片.mp4')?.notes[0];
    } finally { db.close(); }
  };
}

// Simulate an editor using the exact desktop export. Only the two files generated
// by this test may run here. The received progress documents are never executed.
async function saveEditorCopy(source, dest, initial) {
  assert.ok(source === output('html') || source === rework);
  const editor = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true,
    webPreferences: {
      partition: 'editor-qa-' + initial.length,
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      webSecurity: true, spellcheck: false, devTools: false,
    },
  });
  const contents = editor.webContents;
  try {
    const mainURL = pathToFileURL(source).href;
    contents.session.webRequest.onBeforeRequest((details, callback) => {
      const allowed = (details.resourceType === 'mainFrame' && details.url === mainURL)
        || (details.resourceType === 'image' && details.url.startsWith('data:image/'));
      callback({ cancel: !allowed });
    });
    contents.session.enableNetworkEmulation({ offline: true });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await editor.loadFile(source);
    const result = await contents.executeJavaScript('(' + generateProgress.toString() + ')()', true);
    assert.deepEqual(result.initial, initial);
    assert.ok(result.copy.startsWith('<!doctype html>'));
    assert.ok(result.copy.includes('id="review-progress"'));
    assert.ok(!result.copy.includes('只保留在本机的草稿'));
    fs.writeFileSync(dest, result.copy, { mode: 0o600 });
  } finally {
    if (!editor.isDestroyed()) editor.destroy();
  }
}

async function generateProgress() {
  const boxes = Array.from(document.querySelectorAll('article.note .done input'));
  const initial = boxes.map(box => box.checked);
  const pending = boxes.find(box => !box.checked && !box.disabled);
  if (!pending) throw Error('没有可供剪辑师勾选的未完成意见。');
  pending.click();
  if (!pending.checked) throw Error('勾选剪辑完成失败。');
  // Capture the product's Blob before the native download prompt. Neither the
  // markup nor the machine-readable progress data is synthesized by the test.
  let saved;
  const make = URL.createObjectURL;
  const click = HTMLAnchorElement.prototype.click;
  try {
    URL.createObjectURL = blob => { saved = blob; return make.call(URL, blob); };
    HTMLAnchorElement.prototype.click = () => {};
    document.getElementById('copy').click();
    if (!saved) throw Error('「保存进度副本」未生成可回传的 HTML。');
    return { initial, copy: await saved.text() };
  } finally {
    URL.createObjectURL = make;
    HTMLAnchorElement.prototype.click = click;
  }
}

function checkDeliveries(local) {
  const pdf = fs.readFileSync(output('pdf'));
  const html = fs.readFileSync(output('html'), 'utf8');
  const csv = fs.readFileSync(output('csv'), 'utf8');
  const json = fs.readFileSync(output('json'), 'utf8');
  const data = JSON.parse(json);
  assert.equal(data.format, 'offline-video-review');
  assert.equal(data.video.name, '本地试片.mp4');
  assert.equal(data.video.fingerprint.length, 64);
  assert.equal(data.author, '示例导演');
  assert.equal(data.notes.length, 2);
  const [point, range] = data.notes;
  assert.equal(point.text, '本地试片核对');
  assert.equal(point.category, '画面');
  assert.equal(point.status, 'open');
  assert.equal(point.end, null);
  assert.ok(range.end > range.start && range.start > point.start);
  assert.equal(range.status, 'done');
  assert.equal(point.references.length, 1);
  assert.equal(point.references[0].name, '参考构图.png');
  assert.match(point.references[0].src, /^data:image\/jpeg;base64,/);
  assert.match(point.annotatedImage, /^data:image\/jpeg;base64,/);
  assert.ok(point.annotatedImage === local.image);
  assert.equal(local.markup.marks[0].tool, 'arrow');
  assert.ok(local.markup.base.startsWith('data:image/jpeg;base64,'));
  assert.ok(local.markup.base !== local.image);
  for (const doc of [json, html, csv]) {
    assert.ok(!doc.includes(local.markup.base), '不得交付可编辑底图');
    assert.ok(!doc.includes('只保留在本机的草稿'), '不得交付未提交的草稿');
    assert.ok(!doc.includes('data:video/'), '不得嵌入视频原件');
  }
  assert.ok(data.notes.every(note => !('markup' in note) && !('image' in note)));
  assert.ok(!pdf.includes(Buffer.from(local.markup.base.split(',')[1], 'base64')));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.includes(Buffer.from('%%EOF')));
  assert.ok(/\/Subtype\s*\/Image\b/.test(pdf.toString('latin1')), 'PDF 缺少图片');
  for (const text of ['本地试片核对', '区间声音微调', '示例导演', 'id="clip"', 'id="query"', 'id="unfinished"']) {
    assert.ok(html.includes(text), '交互单缺少 ' + text);
  }
  assert.ok(html.includes(point.annotatedImage) && html.includes(point.references[0].src));
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.includes('本地试片核对') && csv.includes('参考构图.png'));
  assert.ok(!csv.includes('区间声音微调') && !csv.includes('data:image/'));
  assert.equal(csv.trim().split(/\r?\n/).length, 2);
}

app.once('browser-window-created', (_event, win) => {
  const wc = win.webContents;
  wc.on('console-message', details => {
    if (['warning', 'error'].includes(details.level)) console.log(String(details.message).slice(0, 160));
  });
  wc.on('did-fail-load', (_ev, code, reason, url) => console.error('load', code, reason, url.slice(0, 80)));
  wc.session.enableNetworkEmulation({ offline: true });
  wc.on('preload-error', (_ev, _path, error) => console.error(error));
  const js = expression => wc.executeJavaScript(expression, true);
  const wait = async (expression, timeout = 11000) => {
    const end = Date.now() + timeout;
    do {
      if (await js(expression)) return;
      await sleep(70);
    } while (Date.now() < end);
    console.error('状态', await js('document.body.innerText.slice(0, 700)'));
    throw Error('等待超时 ' + expression);
  };
  async function seek(seconds) {
    await js('el("video").currentTime=' + seconds);
    await wait('!el("video").seeking && Math.abs(Number(el("timeline-seek").getAttribute("aria-valuenow"))-' + seconds + ') < .08');
  }

  async function prepareReview() {
    await seek(7.2);
    await js('press("add-point");change("note-text","本地试片核对","input");change("note-category","画面");press("capture")');
    await wait('pick(".shot-editor[open] canvas")?.clientWidth>120 && !pick(".shot-editor [data-save]").disabled');
    await js('drawArrow()');
    assert.equal(await js('pick(".shot-editor [data-undo]").disabled'), false);
    await js('pick(".shot-editor [data-undo]").click();pick(".shot-editor [data-redo]").click();pick(".shot-editor [data-save]").click()');
    await wait('el("draft-thumbnail").naturalWidth>0 && !pick(".shot-editor[open]")');
    await js('addReference()');
    await wait('pick("#references img")?.naturalWidth>0');
    await js('press("save-note")');
    await wait('el("toast").textContent.includes("已保存") && !el("export").disabled');
    const local = await js('storedNote()');
    assert.equal(local?.markup?.marks.length, 1);

    await seek(9.2);
    await js('press("add-range")');
    await seek(12);
    await js('press("add-range");change("note-text","区间声音微调","input");change("note-category","声音");press("save-note")');
    await wait('el("note-count").textContent==="2"');
    await js('pick("#notes-list article:last-of-type .note-state").click()');
    await wait('pick("#resolution progress").value===1');
    await js('pick("[data-filter=done]").click()');
    assert.equal(await js('pick("#notes-list article:not([hidden]) p").textContent'), '区间声音微调');
    await js('pick("[data-filter=all]").click();press("search-toggle");change("category-filter","画面");change("note-search","核对","input")');
    assert.equal(await js('el("note-count").textContent'), '1 / 2');
    assert.equal(await js('pick("#notes-list article:not([hidden]) p").textContent'), '本地试片核对');
    await js('press("add-point");change("note-text","只保留在本机的草稿","input")');
    await wait('el("draft-status").textContent.includes("草稿已保存")');
    console.log('本地单点、可编辑标注、参考图、片段、分类与状态筛选、自动草稿通过');
    return local;
  }

  async function exportReview() {
    const attempts = [];
    dialog.showSaveDialog = async (_window, options) => {
      const ext = path.extname(options.defaultPath).slice(1);
      attempts.push(ext);
      assert.ok(['pdf', 'html', 'csv', 'json'].includes(ext));
      assert.deepEqual(options.filters[0].extensions, [ext]);
      return attempts.length === 1 ? { canceled: true } : { canceled: false, filePath: output(ext) };
    };
    await js('press("export")');
    assert.ok(await js('el("export-dialog").open && el("export-form").elements.format.value==="pdf"'));
    await js('change("byline","示例导演");press("save-export")');
    await wait('!el("save-export").disabled');
    assert.deepEqual(attempts, ['pdf']);
    assert.ok(await js('el("export-dialog").open'));
    assert.ok(!fs.existsSync(output('pdf')));
    for (const type of ['pdf', 'html', 'csv', 'json']) {
      if (type !== 'pdf') {
        await js('press("export");pick("#format-list input[value=' + type + ']").click()');
      }
      if (type === 'csv') await js('change("export-scope","visible")');
      assert.ok(await js('el("export-summary").textContent.includes("' + (type === 'csv' ? 1 : 2) + ' 条意见")'));
      await js('press("save-export")');
      await wait('!el("export-dialog").open || el("export-help").textContent.includes("未能保存")', 24000);
      assert.equal(await js('el("export-dialog").open'), false, '导出失败 ' + type);
      assert.ok(fs.existsSync(output(type)), '未写入 ' + type);
    }
    assert.deepEqual(attempts, ['pdf', 'pdf', 'html', 'csv', 'json']);
  }

  async function dropReply(file) {
    const reply = fs.readFileSync(file, 'utf8');
    await js('dropProgress(' + JSON.stringify(reply) + ',' + JSON.stringify(path.basename(file)) + ')');
    await wait('el("import-dialog").open');
  }

  async function practiceReturn(file) {
    await dropReply(file);
    await wait('!el("apply-return").disabled');
    assert.deepEqual(await js('Array.from(el("return-counts").querySelectorAll("b"),x=>x.innerText)'), ['3','2','1','0']);
    await js('press("apply-return")');
    await wait('el("review-dialog").open && el("revision-video").readyState>=2 && !!pick("#decision-note .approve")');
    assert.equal(await js('el("review-counter").textContent'), '1 / 3');
    await js('pick("#decision-note .approve").click()');
    await wait('!!pick("#decision-note .undo-review")');
    await js('press("jump-review");insertFiles("revision-file",clip("演练修订版.mp4"))');
    await wait('el("revision-video").readyState>=2 && Math.abs(el("revision-video").currentTime-27.2)<.05 && !!pick("#decision-note img")?.naturalWidth');
    assert.equal(await js('el("review-counter").textContent'), '3 / 3');
    await js('press("use-source")');
    await wait('el("use-source").innerText==="查看修订片" && el("revision-video").readyState>=2');
    await js('press("use-source")');
    await wait('el("review-playing").innerText.includes("演练修订版.mp4") && el("revision-video").readyState>=2');
    const src=await js('el("revision-video").src');
    await dropReply(file);
    await wait('!el("view-existing").hidden');
    await js('el("import-dialog").close()');
    assert.equal(await js('el("revision-video").src'), src);
    assert.equal(await js('el("review-counter").textContent'), '3 / 3');
    await js('el("review-dialog").close()');
    await wait('!pick("dialog[open]")');
    console.log('交付演练文件直接拖入、两条待复审、截图、原片与修订片来回切换、取消重复导入保持位置通过');
  }

  async function reviewBeforeRelink() {
    assert.equal(await js('el("video").readyState'), 0);
    await dropReply(firstReply);
    await wait('el("view-existing").getClientRects().length > 0 && !el("view-existing").disabled');
    assert.equal(await js('el("apply-return").disabled'), true);
    await js('press("view-existing")');
    await wait('el("review-dialog").open && !!pick("#decision-note .review-current[data-stage] .undo-review")');
    const stage = await js('pick("#decision-note .review-current").dataset.stage');
    assert.ok(['approved', 'returned'].includes(stage));
    assert.equal(await js('el("video").readyState'), 0);
    assert.equal(await js('(async()=> (await storedNote()).decision)()'), 'approved');
    await js('el("review-dialog").close()');
    await wait('!pick("dialog[open]")');
    console.log('未选原片时拖入旧进度，定位已保存的导演结论，不自动打开视频');
  }

  async function importReply(file, before, after) {
    await dropReply(file);
    await wait('!!pick("#return-items .return-item") || !el("apply-return").disabled || el("view-existing").getClientRects().length > 0');
    const stages = 'Array.from(document.querySelectorAll("#notes-list article"), row => row.dataset.stage)';
    assert.deepEqual(await js(stages), before, '预览不改动本地审批状态');
    if (!after) {
      assert.equal(await js('el("apply-return").disabled'), true, '旧回传不能覆盖导演结论');
      await js('el("import-dialog").close()');
    } else {
      await wait('!el("apply-return").disabled');
      await js('press("apply-return")');
      await wait('!el("import-dialog").open && (' + stages + ').join() === ' + JSON.stringify(after.join()));
      await js('if(el("review-dialog").open) el("review-dialog").close()');
    }
    assert.deepEqual(await js(stages), after || before);
    assert.equal(await js('el("media-title").textContent'), '本地试片.mp4');
    assert.equal(await js('el("note-text").value'), '只保留在本机的草稿');
  }

  async function reviewReturnedEdits() {
    await saveEditorCopy(output('html'), firstReply, [false, true]);
    await js('pick("[data-filter=all]").click();if(!el("filters").hidden)press("search-toggle")');
    await importReply(firstReply, ['open', 'done'], ['done', 'done']);
    await js('pick("#notes-list article:first-of-type .approve").click()');
    await wait('pick("#notes-list article:first-of-type").dataset.stage === "approved"');
    await js('pick("#notes-list article:last-of-type .reject").click()');
    await wait('el("return-reason").closest("dialog").open');
    await js('change("return-reason",' + JSON.stringify(reason) + ',"input");press("confirm-reject")');
    await wait('pick("#notes-list article:last-of-type").dataset.stage === "returned" && !pick("dialog[open]")');
    await wait('(async()=> (await storedNote()).decision === "approved")()');
    assert.equal(await js('el("note-text").value'), '只保留在本机的草稿');
    dialog.showSaveDialog = async (_window, options) => {
      assert.equal(path.extname(options.defaultPath), '.html');
      return { canceled: false, filePath: rework };
    };
    await js('press("export");pick("#format-list input[value=html]").click();change("export-scope","returned")');
    assert.ok(await js('el("export-summary").textContent.includes("1 条意见")'));
    await js('press("save-export")');
    await wait('!el("export-dialog").open');
    const html = fs.readFileSync(rework, 'utf8');
    assert.ok(html.includes('区间声音微调') && html.includes(reason));
    assert.ok(!html.includes('本地试片核对') && !html.includes('只保留在本机的草稿'));
    await saveEditorCopy(rework, secondReply, [false]);
    console.log('完成勾选、保存进度副本、拖入匹配、逐条通过与打回、带理由的返修单再导出通过');
  }

  async function restoreAndCompare() {
    await wait('el("notes-list").textContent.includes("本地试片核对") && pick("#notes-list img")?.naturalWidth>0');
    await wait('el("video").currentTime>11 && el("draft-status").textContent.includes("已恢复草稿")');
    assert.equal(await js('el("note-text").value'), '只保留在本机的草稿');
    assert.equal(await js('pick("#resolution progress").value'), 1);
    assert.equal(await js('(async()=> (await storedNote()).markup.marks[0].tool)()'), 'arrow');
    await importReply(firstReply, ['approved', 'returned'], null);
    await importReply(secondReply, ['approved', 'returned'], ['approved', 'done']);
    console.log('重启后导演结论不受旧副本影响，第二轮返修勾选仅将相应意见送回复审');
    console.log('重启后重新选片，意见、标注层、观看位置、状态和草稿恢复通过');
    await js('press("open-demo")');
    await wait('el("media-title").innerText.includes("示例") && !el("play").disabled');
    await js('press("history-notes-tab");insertFiles("history-input",new File([' +
      JSON.stringify(fs.readFileSync(output('json'), 'utf8')) + '],"示例.json",{type:"application/json"}))');
    await wait('el("history-panel").textContent.includes("本地试片核对") && pick("#history-panel img")?.naturalWidth>0');
    assert.equal(await js('el("history-list").querySelectorAll("article").length'), 2);
    assert.equal(await js('el("history-list").querySelectorAll("img").length'), 2);
    await js('insertFiles("compare-file",clip("初剪副本.mp4"))');
    await wait('el("compare-message").innerText.includes("画面匹配完成")');
    await js('pick("#history-panel article button.note-time").click()');
    await wait('el("old-video").currentTime>7 && el("video").currentTime>7');
    assert.equal(await js('el("note-count").textContent'), '0');
    console.log('导出的 JSON、截图和参考图可重新导入，跳转对照和本版记录隔离通过');
    // Simulate a close before the deferred draft write takes place.
    await js('press("current-notes-tab");press("add-point");el("note-text").value="测试未保存草稿"');
    let prompted = false;
    dialog.showMessageBoxSync = () => { prompted = true; return 0; };
    win.close();
    await sleep(450);
    assert.ok(prompted && !win.isDestroyed());
    console.log('取消退出时仍保留未保存的草稿');
  }

  wc.once('did-finish-load', async () => {
    try {
      assert.ok(wc.session.storagePath.startsWith(qa));
      const state = await js('[location.href,isSecureContext,typeof window.require,typeof window.soloReview?.save,!!crypto.subtle]');
      await assert.rejects(wc.session.fetch('http://127.0.0.1:49783/'), /ERR_BLOCKED_BY_CLIENT|ERR_INTERNET_DISCONNECTED/);
      assert.deepEqual(state, ['reviewsolo://app/', true, 'undefined', 'function', true]);
      console.log('独立页面与请求拦截通过');
      await js('(' + installFixtures.toString() + ')()');
      if (!secondLaunch) {
        if(process.env.REVIEW_PRACTICE) await practiceReturn(process.env.REVIEW_PRACTICE);
        await js('press("open-demo")');
        await wait('el("video").readyState>=2 && !el("play").disabled');
        await js('press("next-frame");press("more-btn");press("open-manual")');
        await wait('el("guide-frame").contentDocument?.querySelectorAll("figure img").length===11');
        await wait('[...el("guide-frame").contentDocument.querySelectorAll("figure img")].every(img=>img.naturalWidth>0)');
        await js('el("manual-dialog").close()');
        console.log('演示播放与内置教程 11 张配图通过');
      } else {
        await wait('el("resume-video").innerText.includes("继续上次审阅")');
        await reviewBeforeRelink();
      }
      await js('insertFiles("file-input",clip("本地试片.mp4"),clip("片尾片段.mp4"))');
      await wait('el("media-title").textContent==="本地试片.mp4" && el("video").readyState>=2 && !el("play").disabled');
      assert.ok(await js('el("queue").textContent.includes("片尾片段.mp4")'));
      if (!secondLaunch) {
        const local = await prepareReview();
        await exportReview();
        checkDeliveries(local);
        console.log('默认 PDF、取消保存、HTML 交付、筛选 CSV、JSON 和原图隔离通过');
        await reviewReturnedEdits();
      } else {
        await restoreAndCompare();
      }
      await js('window.dispatchEvent(new Event("pagehide"))');
      wc.session.flushStorageData();
      await sleep(180);
      clearTimeout(watchdog);
      app.exit(0);
    } catch (error) { console.error(error); app.exit(1); }
  });
});
