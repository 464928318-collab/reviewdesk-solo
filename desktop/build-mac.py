"""Assemble a local standalone macOS app from a local Electron runtime and built pages."""
from pathlib import Path
import json
import os
import plistlib
import re
import subprocess
import tempfile

src = Path(__file__).resolve().parent.parent
meta = json.loads((src/'package.json').read_text())
name, version = meta['productName'], meta['version']
app_id = 'local.reviewdesk.solo'
runtime = Path(os.environ.get('ELECTRON_RUNTIME', src/'node_modules/electron/dist/Electron.app')).expanduser().resolve()/'Contents'
outdir = Path(os.environ.get('REVIEW_OUTPUT',src/'dist')).resolve()
outdir.mkdir(parents=True, exist_ok=True)
output = outdir/(name+'.app')
if output.exists():
    raise SystemExit('请先将已有测试版移出输出目录，再运行打包脚本，以免覆盖。')
if not (runtime/'MacOS/Electron').is_file():
    raise SystemExit('请通过 ELECTRON_RUNTIME 指定本机的 Electron.app。')

def copy(source, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(['/usr/bin/ditto', '--norsrc', '--noextattr', '--noacl', source, dest], check=True)

def save_plist(file, values):
    file.write_bytes(plistlib.dumps(values))

with tempfile.TemporaryDirectory(prefix='.assemble-', dir=outdir) as temp:
    bundle = Path(temp)/output.name
    contents = bundle/'Contents'
    resources = contents/'Resources'
    app = resources/'app'
    # Copy only the stock executable, frameworks and default Electron archive.
    copy(runtime/'MacOS/Electron', contents/'MacOS/Electron')
    copy(runtime/'Frameworks', contents/'Frameworks')
    for locale in ('zh_CN', 'zh_TW', 'en'):
        (resources/(locale+'.lproj')).mkdir(parents=True)
    info = dict(CFBundleIdentifier=app_id, CFBundleName=name, CFBundleDisplayName=name,
        CFBundleDevelopmentRegion='zh_CN', CFBundleExecutable='Electron',
        CFBundlePackageType='APPL', CFBundleInfoDictionaryVersion='6.0',
        CFBundleIconFile='AppIcon.icns', CFBundleShortVersionString=version, CFBundleVersion=version,
        LSApplicationCategoryType='public.app-category.video', LSMinimumSystemVersion='13.0',
        NSHighResolutionCapable=True, NSPrincipalClass='AtomApplication', NSMainNibFile='MainMenu',
        NSRequiresAquaSystemAppearance=False, NSQuitAlwaysKeepsWindows=False,
        LSEnvironment={'MallocNanoZone':'0'}, NSSupportsAutomaticGraphicsSwitching=True)
    archive = 'Resources/default_app.asar'
    if (runtime/archive).exists():
        copy(runtime/archive, contents/archive)
        integrity = plistlib.loads((runtime/'Info.plist').read_bytes()).get('ElectronAsarIntegrity', {})
        if archive in integrity:
            info['ElectronAsarIntegrity'] = {archive:integrity[archive]}
    save_plist(contents/'Info.plist', info)
    for helper in (contents/'Frameworks').glob('Electron Helper*.app'):
        plist = helper/'Contents/Info.plist'
        helper_meta = plistlib.loads(plist.read_bytes())
        suffix = re.sub('[^a-z0-9]+', '', helper.stem.lower().replace('electron', ''))
        helper_meta['CFBundleIdentifier'] = app_id + '.' + suffix
        save_plist(plist, helper_meta)
    for license_name in ('LICENSE', 'LICENSES.chromium.html'):
        license_path = runtime.parent.parent / license_name
        if not license_path.is_file():
            raise SystemExit('请将官方发行包中的 ' + license_name + ' 保留在 Electron.app 同级目录。')
        copy(license_path, resources / ('Electron-' + license_name))
    copy(src/'LICENSE', resources/'LICENSE.txt')
    copy(src/'desktop/AppIcon.icns', resources/'AppIcon.icns')
    for file in ['main.cjs', 'preload.cjs']:
        copy(src/'desktop'/file, app/file)
    for file in ['index.html','manual.html','manual-images/overview.png','manual-images/compose.png',
                 'manual-images/annotate.png','manual-images/compare.png','manual-images/export.png',
                 'manual-images/player.png','manual-images/share.png','manual-images/files.png',
                 'manual-images/receive.png','manual-images/director.png','manual-images/redo.png']:
        copy(src/'public'/file, app/'public'/file)
    manifest = dict(name=meta['name'], productName=name, version=version, private=True, main='main.cjs')
    (app/'package.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
    subprocess.run(['codesign','--force','--deep','--sign','-',bundle], check=True)
    subprocess.run(['codesign','--verify','--deep','--strict',bundle], check=True)
    bundle.rename(output)
    print(output)
