# 本地运行和构建

## 试用

解压下载的整个仓库，在桌面浏览器中打开 `public/index.html`。选择「更多 → 打开复审演练」，或把 `examples/editor-progress.html` 拖入页面。完整教程在 `public/manual.html`，图片在相邻的 `manual-images` 目录中。

浏览器会把记录保存在本机。请保持同一个浏览器用户和打开方式，避免用无痕窗口。更换浏览器、挪动文件或清理网站数据后可能找不到旧记录。请定期导出 JSON 和图文清单。

如果浏览器限制本地文件存储或嵌入教程，可在仓库根目录执行以下命令，再访问 <http://127.0.0.1:8765/>。仅向本机提供构建产物，结束时按 Ctrl+C。

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory public
```

## 从源码构建

使用 Node.js 18.20 或更高版本和 Python 3。网页构建和单元测试不需要安装 npm 依赖。

```sh
node build.mjs
node manual/build.mjs
node --test test/manual.test.mjs
node --test test/*.test.mjs
```

修改教程时，编辑 `manual/chapters.mjs` 和 `manual/shots/`，重新生成页面和图片。

## 在 Apple 芯片 Mac 上构建桌面测试版

需要 macOS 13 或更新版本、Xcode 命令行工具和官方 [Electron 的 macOS arm64 发行包](https://github.com/electron/electron/releases)。保留解压目录中的 Electron.app、LICENSE、LICENSES.chromium.html。确认所用版本来自官方，按实际解压位置设置路径。

```sh
export ELECTRON_RUNTIME="/path/to/electron-darwin-arm64/Electron.app"
npm run mac
REVIEW_PRACTICE="$PWD/examples/editor-progress.html" python3 test/smoke-mac.py
```

产物默认写入 `dist/`，已有同名应用时会停止。可设置 `REVIEW_OUTPUT` 切换打包和测试目录。桌面版本机签名，未做 Apple 公证。桌面测试使用临时应用、独立数据目录和演练素材。应用内文件保存、在访达中显示等原生功能仅限桌面版，浏览器版按浏览器的下载或打印设置处理。

## 文件说明

- `return-reader.js` 只从回传文件读取进度数据。原意见、截图和导演判定保留在本机。
- `review-state.js` 根据视频、意见编号、轮次和内容核对回传，旧版进度副本按唯一匹配规则处理。
- `review.js` 提供导入预览、逐条复审、切换修订片及打回操作。
- `handoff.js` 生成可独立打开的审片单。原视频不会进入审片单。
