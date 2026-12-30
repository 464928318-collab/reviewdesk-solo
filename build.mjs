import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const read = (path, encoding = 'utf8') => readFileSync(new URL(path, import.meta.url), encoding);
let html = read('index.html');
function inject(token, data) {
  if (!html.includes(token)) throw Error('缺少模板占位符 ' + token);
  html = html.replaceAll(token, () => data);
}
for (const [token, file] of Object.entries({
  MAIN_CSS: 'style.css', REVIEW_CSS: 'review.css', DESK_CSS: 'workbench.css', PLAYER_CSS: 'playback.css', SCREENSHOT_CSS: 'screenshot.css', HISTORY_CSS: 'history.css',
  FRAMES_CODE: 'frames.js', SCREENSHOT_CODE: 'screenshot.js', ALIGNMENT_CODE: 'alignment.js',
  HISTORY_CODE: 'history.js', SHORTCUTS_CODE: 'shortcuts.js', HANDOFF_CODE: 'handoff.js', DESK_CODE: 'workbench.js', PLAYER_CODE: 'playback.js', RETURN_CODE: 'return-reader.js', STATE_CODE: 'review-state.js', REVIEW_CODE: 'review.js', MAIN_CODE: 'app.js',
})) inject('/* ' + token + ' */', read(file).replaceAll('</script', '<\\/script'));
const timeline = ['viewport', 'follow'].map(key =>
  read('assets/timeline-' + key + '.js').replaceAll('export function ', 'function '));
inject('/* TIMELINE_UTILITIES */', 'const OfflineTimeline = (() => {\n' + timeline.join('\n')
  + '\nreturn { createTimelineWindow, createTimelineFollowIndex };\n})();');
inject('/* PRACTICE_DATA */',read('assets/practice.json').replaceAll('<','\\u003c'));
inject('/* DEMO_DATA */', read('assets/demo.mp4', 'base64'));
inject('@@BRAND_FAVICON@@', read('brand/favicon.png', 'base64'));
inject('@@BRAND_DARK@@', read('brand/wordmark-dark.png', 'base64'));
mkdirSync(new URL('./public/', import.meta.url), { recursive: true });
writeFileSync(new URL('./public/index.html', import.meta.url), html);
