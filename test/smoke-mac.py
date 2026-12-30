"""Check an isolated, disposable copy twice without opening the user's profile."""
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import json
import subprocess
import plistlib

src = Path(__file__).resolve().parent.parent
manifest = json.loads((src/'package.json').read_text())
name = manifest['productName']
output = Path(os.environ.get('REVIEW_OUTPUT') or src/'dist').expanduser().resolve()
source = output if output.suffix == '.app' else output/(name+'.app')
info_file = source/'Contents/Info.plist'
if not info_file.is_file():
    raise SystemExit(f'未找到独立离线版测试包 {source}')
info = plistlib.loads(info_file.read_bytes())
if (info.get('CFBundleIdentifier') != 'local.reviewdesk.solo' or
        info.get('CFBundleShortVersionString') != manifest['version']):
    raise SystemExit('应用标识或版本与待测源码不符，请将 REVIEW_OUTPUT 设置为本次打包目录。')
with TemporaryDirectory(prefix='reviewdesk-local-test-',dir='/private/tmp') as work:
    root = Path(work)
    qa = root/'ReviewDeskTest.app'
    subprocess.run(['ditto','--norsrc','--noextattr','--noacl',source,qa],check=True)
    bundle = qa/'Contents'
    p = bundle/'Info.plist'
    info = plistlib.loads(p.read_bytes())
    info.update(CFBundleIdentifier='local.reviewdesk.solo.qa',CFBundleName='离线审片测试',CFBundleDisplayName='离线审片测试')
    p.write_bytes(plistlib.dumps(info))
    code = bundle/'Resources/app/main.cjs'
    text = code.read_text()
    placement = "path.join(app.getPath('appData'), appID)"
    if text.count(placement) != 1:
        raise SystemExit('无法定位测试副本的本机数据路径，已停止启动。')
    text = text.replace(placement, json.dumps(str(root/'profile')))
    text = text.replace("win.once('ready-to-show', () => win?.show());", '')
    text += "\nrequire('./desktop-smoke.cjs');\n"
    code.write_text(text)
    code.with_name('desktop-smoke.cjs').write_bytes((src/'test/desktop-smoke.cjs').read_bytes())
    subprocess.run(['codesign','--deep','--force','--sign','-',qa],check=True)
    for attempt in (1,2):
        subprocess.run([bundle/'MacOS/Electron'], check=True, timeout=85, cwd=root)
