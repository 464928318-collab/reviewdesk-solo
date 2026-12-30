import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { chapters } from './chapters.mjs';

const dir = new URL('../public/', import.meta.url);
mkdirSync(new URL('manual-images/', dir), { recursive: true });
const html = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const num = i => String(i + 1).padStart(2, '0');

function picture({ shot, caption, title }) {
  if (!shot) return '';
  const file = new URL('./shots/' + shot + '.png', import.meta.url);
  const png = readFileSync(file);
  if (png.toString('ascii', 1, 4) !== 'PNG') throw Error('教程截图需要 PNG 格式，当前文件 ' + shot);
  const src = 'manual-images/' + shot + '.png';
  copyFileSync(file, new URL(src, dir));
  return `<figure>
    <button class="zoom" type="button" aria-label="放大查看${html(title)}配图">
      <img src="${src}" alt="${html(caption)}" width="${png.readUInt32BE(16)}" height="${png.readUInt32BE(20)}">
      <span aria-hidden="true">＋ 放大</span>
    </button><figcaption>${html(caption)}</figcaption>
  </figure>`;
}

const links = chapters.map((c, i) => `<a href="#${c.id}"><span>${num(i)}</span>${html(c.title)}</a>`).join('\n');
const sections = chapters.map((c, i) => `<section id="${c.id}" aria-labelledby="title-${c.id}">
  <h2 id="title-${c.id}" tabindex="-1"><span>${num(i)}</span>${html(c.title)}</h2>
  <p class="lead">${html(c.intro)}</p>
  ${picture(c)}
  ${c.steps ? '<ol>' + c.steps.map(([name, detail]) =>
    `<li><strong>${html(name)}</strong><p>${html(detail)}</p></li>`).join('') + '</ol>' : ''}
  ${c.keys ? '<dl>' + c.keys.map(([key, action]) =>
    `<div><dt><kbd>${html(key)}</kbd></dt><dd>${html(action)}</dd></div>`).join('') + '</dl>' : ''}
  <aside>${html(c.tip)}</aside>
</section>`).join('\n');

const page = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>图文使用教程 · 准备上传 · 离线版</title>
<style>
:root { color-scheme:dark; --bg:#151919; --mint:#a7efdc; --secondary:#a3b3af; --line:#34403e; --surface:#1c2322 }
* { box-sizing:border-box }
[hidden] { display:none!important }
body { margin:0; background:var(--bg); color:#ebf2ef; font:14px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; overflow-wrap:anywhere }
button,input { font:inherit; color:inherit }
button,a { cursor:pointer; -webkit-tap-highlight-color:transparent }
:focus-visible { outline:2px solid var(--mint);outline-offset:3px }
.layout { max-width:1200px; margin:auto; display:grid; grid-template-columns:225px minmax(0,1fr); gap:clamp(24px,4vw,60px); padding:0 clamp(20px,3.4vw,48px) }
header { position:sticky; top:0; align-self:start; padding:26px 0; max-height:100vh; overflow:auto; background:var(--bg); z-index:2 }
h1,h2,p,figure,ol,dd,dl { margin:0 }
h1 { font-size:19px; font-weight:650; letter-spacing:.02em }
.sub { font-size:12px; letter-spacing:.07em; color:var(--mint) }
input { width:100%; padding:8px 10px; border:1px solid var(--line); border-radius:8px; background:var(--surface); min-width:0; display:block; margin:18px 0 14px }
input::placeholder {color:var(--secondary)}
nav a { color:#bdccc8; display:flex; align-items:center; gap:11px; padding:10px 9px; border-radius:7px; text-decoration:none; margin-bottom:4px; font-weight:500 }
nav a:hover { background:var(--surface); color:#fff }
nav a[aria-current] { color:var(--mint); background:#233633 }
nav span, h2 span { font-family:ui-monospace,monospace; font-size:12px; font-weight:500; font-variant-numeric:tabular-nums; color:var(--secondary) }
nav a[aria-current] span { color:inherit }
#match { font-size:12px; color:var(--secondary); margin-top:12px; }
main { min-width:0; padding-bottom:48px }
section { padding:29px 0 32px; border-bottom:1px solid var(--line) }
section:last-of-type {border:0}
h2 { display:flex; align-items:center; gap:12px; font-size:clamp(20px,2.5vw,26px); font-weight:650; line-height:1.4; outline:none!important }
h2 span { display:inline-grid; place-items:center; width:32px; height:28px; flex:none; color:var(--mint); background:#243935; border-radius:7px; font-size:14px }
.lead { margin:10px 0 20px; color:#c3cfcc; font-size:15px }
figure {margin-bottom:22px}
.zoom {position:relative; padding:0; background:var(--surface); display:block; border:1px solid #3e4c49; border-radius:10px; overflow:hidden; width:100%; cursor:zoom-in}
.zoom:hover {border-color:var(--mint)}
.zoom img {display:block; width:100%; height:auto;}
.zoom span {position:absolute;bottom:8px;right:8px;background:#07100fdf;padding:3px 9px;border-radius:6px;font-size:12px;border:1px solid #ffffff38}
figcaption {margin:8px 1px 0;color:var(--secondary);font-size:13px}
ol {list-style:none;padding:0;counter-reset:step}
li {counter-increment:step;position:relative;padding-left:33px;margin-bottom:17px}
li::before {content:counter(step); display:grid; place-items:center; position:absolute; left:0; top:2px; width:21px; height:21px; font-size:12px; font-weight:600; border:1px solid #405953; color:var(--mint); border-radius:50%}
li strong {font-size:15px;font-weight:600} li p {color:#c1cecb;margin-top:3px}
aside {border-left:3px solid #7ddac2; background:#1e2c29; padding:12px 15px; color:#d0e7e0; border-radius:0 7px 7px 0}
dl {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,275px),1fr));gap:0 22px;margin-bottom:20px}
dl div {display:flex;align-items:center;gap:14px;justify-content:space-between;padding:11px 0;border-bottom:1px solid var(--line)}
kbd {display:block;white-space:nowrap;border:1px solid #41514e; background:#24302e; color:var(--mint); border-radius:5px;padding:2px 8px; font:13px/1.55 ui-monospace,monospace}
dd {text-align:right}
#empty {margin:38px 0;color:var(--secondary)}
#reset,#close-photo {background:#25332f; border:1px solid #475d56; border-radius:7px; padding:6px 12px; color:var(--mint)}
#reset {margin-top:12px}
dialog {border:none;background:transparent;padding:0;color:inherit;width:98vw;max-width:none;max-height:99dvh;text-align:center}
dialog::backdrop {background:rgba(5,9,8,.96)}
dialog img {display:block; width:100%; height:auto; object-fit:contain; max-height:calc(98dvh - 60px); margin:0 auto; cursor:zoom-out}
dialog div {display:flex;align-items:center;justify-content:space-between;gap:12px; text-align:left;padding:6px 10px; font-size:13px}
#close-photo {flex:none}
body:has(dialog[open]) {overflow:hidden}
@media(max-width:780px){
 .layout {display:block;padding:0 16px}
 header {padding:10px 0 7px;border-bottom:1px solid var(--line);max-height:none}
 .sub,h1 {display:none}
 input {margin:0 0 6px;padding:6px 10px}
 nav {display:flex;gap:4px;overflow:auto;scrollbar-width:thin}
 nav a {flex:none;gap:6px;font-size:13px;padding:6px 8px;margin:0}
 #match {position:absolute;left:-10000px}
 section {padding:20px 0 24px;scroll-margin-top:112px}
}
@media(max-height:380px){header{position:static}section{scroll-margin-top:0}}
</style></head>
<body><div class="layout">
<header><div class="sub">准备上传 · 离线版</div><h1>图文使用教程</h1>
<input id="find" type="search" autocomplete="off" aria-label="搜索教程" placeholder="搜索步骤，如 打点、导出">
<nav aria-label="教程目录">${links}</nav><div id="match" role="status" aria-live="polite"></div></header>
<main>
${sections}
<div id="empty" hidden><strong>没有找到匹配的章节</strong><p>试试「打点」「截图」或「快捷键」。</p><button id="reset">查看全部章节</button></div>
</main></div>
<dialog id="lightbox" aria-labelledby="photo-title"><div><strong id="photo-title"></strong><button id="close-photo">关闭大图</button></div><img alt=""></dialog>
<script>
const byId = id => document.getElementById(id);
const field = byId('find');
const photo = byId('lightbox');
const nav = document.querySelector('nav');
const headers = document.querySelector('header');
const normalize = str => str.normalize('NFKC').toLowerCase().replace(/\\s+/g, '');
const entries = Array.from(nav.querySelectorAll('a'), link => {
  const section = byId(link.hash.slice(1));
  const entry = {link, section, text: normalize(section.textContent)};
  link.addEventListener('click', event => {
    event.preventDefault();
    section.scrollIntoView({block:'start'});
    section.querySelector('h2').focus({preventScroll:true});
    select(entry);
  });
  return entry;
});
function select(active) {
  for (const {link} of entries) link.removeAttribute('aria-current');
  if (!active) return;
  active.link.setAttribute('aria-current', 'location');
  if (headers.scrollHeight > headers.clientHeight) {
    const row = active.link.getBoundingClientRect();
    const bounds = headers.getBoundingClientRect();
    if (row.top < bounds.top) headers.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) headers.scrollTop += row.bottom - bounds.bottom;
  }
  const start = active.link.offsetLeft - nav.offsetLeft;
  if (start < nav.scrollLeft || start + active.link.offsetWidth > nav.scrollLeft + nav.clientWidth)
    nav.scrollLeft = start;
}
function update() {
  const visible = entries.filter(e => !e.section.hidden);
  if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2 && window.scrollY > 2)
    return select(visible.at(-1));
  const y = getComputedStyle(headers).position === 'sticky' && innerWidth <= 780 ? headers.offsetHeight : 0;
  select(visible.filter(e => e.section.getBoundingClientRect().top < y + 64).at(-1) || visible[0]);
}
function filter() {
  const term = normalize(field.value);
  let count = 0;
  for (const entry of entries) {
    entry.section.hidden = entry.link.hidden = !entry.text.includes(term);
    if (!entry.section.hidden) count++;
  }
  byId('match').textContent = term ? '找到 ' + count + ' 个章节' : '';
  byId('empty').hidden = count > 0;
  window.scrollTo(0, 0);
  update();
}
function reset() { field.value = ''; filter(); field.focus(); }
field.addEventListener('input', filter);
byId('reset').addEventListener('click', reset);
document.addEventListener('scroll', update, {passive:true});
window.addEventListener('resize', update);
for (const btn of document.querySelectorAll('.zoom')) btn.addEventListener('click', () => {
  const img = btn.querySelector('img');
  const large = photo.querySelector('img');
  large.alt = img.alt;
  large.src = img.src;
  byId('photo-title').textContent = btn.closest('section').querySelector('h2').lastChild.textContent;
  photo.showModal();
});
byId('close-photo').addEventListener('click', () => photo.close());
photo.addEventListener('click', event => {
  if (event.target === photo || event.target.tagName === 'IMG') photo.close();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing) return;
  event.preventDefault();
  if (photo.open) photo.close();
  else if (field.value) reset();
  else if (window.parent !== window) window.parent.postMessage({type:'offline-manual-close'}, '*');
});
update();
</script></body></html>`;
writeFileSync(new URL('manual.html', dir), page);

