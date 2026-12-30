(() => {
  'use strict';

  const storageKey = 'offline-review-shortcuts-v1';
  const actions = [
    { id: 'play', label: '播放 / 暂停', base: 'Space' },
    { id: 'slower', label: '降低播放速度', base: 'K' },
    { id: 'faster', label: '提高播放速度', base: 'L' },
    { id: 'previous-frame', label: '上一帧', base: 'ArrowLeft' },
    { id: 'next-frame', label: '下一帧', base: 'ArrowRight' },
    { id: 'previous-note', label: '上一处意见标记', base: 'ArrowUp' },
    { id: 'next-note', label: '下一处意见标记', base: 'ArrowDown' },
    { id: 'timeline-start', label: '跳到视频开头', base: 'Home', added: true },
    { id: 'timeline-end', label: '跳到视频结尾', base: 'End', added: true },
    { id: 'timeline-zoom-in', label: '放大时间线', base: 'Equal', added: true },
    { id: 'timeline-zoom-out', label: '缩小时间线', base: 'Minus', added: true },
    { id: 'point', label: '添加单点意见', base: 'M' },
    { id: 'range', label: '开始 / 结束片段', base: 'Shift+M' },
    { id: 'save-note', label: '保存正在编辑的意见', base: 'Primary+Enter', composer: true },
    { id: 'undo-screenshot', label: '撤销截图标注', base: 'Primary+Z', screenshot: true },
  ];
  const byId = new Map(actions.map(action => [action.id, action]));
  const defaults = () => Object.fromEntries(actions.map(({ id, base }) => [id, base]));
  const modifiers = ['Primary', 'Alt', 'Shift'];
  const arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
  const display = new Map([
    ['Primary', '⌘ / Ctrl'], ['Space', '空格'], ['ArrowLeft', '←'], ['ArrowRight', '→'],
    ['ArrowUp', '↑'], ['ArrowDown', '↓'], ['Plus', '+'], ['Minus', '−'], ['Equal', '='],
    ['Comma', ','], ['Period', '.'], ['BracketLeft', '['], ['BracketRight', ']'],
  ]);
  const punctuation = new Map([
    ['+', 'Plus'], ['-', 'Minus'], ['=', 'Equal'], [',', 'Comma'], ['.', 'Period'], ['[', 'BracketLeft'], [']', 'BracketRight'],
  ]);
  const allowedKeys = new Set([
    'Space', 'Enter', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', ...arrows, ...punctuation.values(),
  ]);
  const nativeWithPrimary = new Set([
    'A', 'C', 'D', 'F', 'G', 'H', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
    'Plus', 'Minus', 'Equal', 'Backspace', 'Delete', 'PageUp', 'PageDown', ...arrows,
  ]);
  const nativeWithPrimaryShift = new Set([
    'A', 'B', 'C', 'D', 'F', 'G', 'I', 'J', 'K', 'N', 'O', 'P', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'Delete',
    'Plus', 'Minus', 'Equal', ...arrows,
  ]);
  const editingKeys = new Set(['A', 'C', 'X', 'V', 'Y', 'Z', 'Space', 'Backspace', 'Delete', ...arrows]);

  function keyName(key) {
    if (key === ' ' || key === 'Spacebar') return 'Space';
    if (punctuation.has(key)) return punctuation.get(key);
    if (allowedKeys.has(key)) return key;
    return /^[a-z0-9]$/i.test(key ?? '') ? key.toUpperCase() : null;
  }

  function fromEvent(event) {
    if (event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph') ||
        (event.ctrlKey && event.metaKey)) return null;
    const active = [];
    if (event.ctrlKey || event.metaKey) active.push('Primary');
    if (event.altKey) active.push('Alt');
    if (event.shiftKey) active.push('Shift');
    const key = keyName(event.key);
    return key ? [...active, key].join('+') : null;
  }

  function displayBinding(binding) {
    return binding ? binding.split('+').map(part => display.get(part) ?? part).join(' + ') : '未设置';
  }

  function reserved(key, active, action) {
    const primary = active.includes('Primary');
    const shift = active.includes('Shift');
    const alt = active.includes('Alt');
    if (alt && (['Space', 'Enter', ...arrows].includes(key) || primary && ['C', 'I', 'J', 'U', 'V'].includes(key))) return true;
    if (key === 'Enter' && !primary) return true;
    if (shift && !alt && !primary && key === 'Delete') return true;
    if (!primary) return false;
    if (action.screenshot && key === 'Z' && !shift && !alt) return false;
    if (/^[0-9]$/.test(key)) return true;
    return (shift ? nativeWithPrimaryShift : nativeWithPrimary).has(key);
  }

  function validate(action, binding, draft) {
    if (binding === null) return '';
    if (typeof binding !== 'string') return '请按一个单键或组合键。';
    const pieces = binding.split('+');
    const key = pieces.pop();
    if (keyName(key) !== key || pieces.length !== new Set(pieces).size ||
        pieces.some(modifier => !modifiers.includes(modifier))) return '这个按键无法用作快捷键。';
    if ((action.composer || action.screenshot) && !pieces.includes('Primary')) return '请用 ⌘ 或 Ctrl 加一个按键，以保留文字输入。';
    if (action.composer && editingKeys.has(key) || reserved(key, pieces, action)) return '这个组合保留给系统或文字编辑。';
    const conflict = actions.find(other => other.id !== action.id &&
      Boolean(other.screenshot) === Boolean(action.screenshot) && draft[other.id] === binding);
    return conflict ? '「' + conflict.label + '」已使用这个快捷键。' : '';
  }

  function read() {
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey));
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return defaults();
      const values = defaults();
      for (const { id } of actions) if (Object.hasOwn(stored, id)) values[id] = stored[id];
      for (const { id, added, base } of actions) {
        if (added && !Object.hasOwn(stored, id) && actions.some(other => other.id !== id &&
          !other.screenshot && Object.hasOwn(stored, other.id) && values[other.id] === base)) values[id] = null;
      }
      return actions.every(action => !validate(action, values[action.id], values)) ? values : defaults();
    } catch {
      return defaults();
    }
  }

  let current = read();

  function matches(event, actionId) {
    return Boolean(current[actionId] && !event.defaultPrevented && fromEvent(event) === current[actionId]);
  }

  function matchPlayer(event) {
    const chord = event.defaultPrevented ? null : fromEvent(event);
    if (!chord) return null;
    const action = actions.find(({ id, composer, screenshot }) => !composer && !screenshot && current[id] === chord);
    if (action) return action.id;
    if ((chord === 'Shift+Plus' || chord === 'Plus') && current['timeline-zoom-in'] === 'Equal') return 'timeline-zoom-in';
    return null;
  }

  function label(id) {
    return displayBinding(current[id]);
  }

  function hint(id, actionText) {
    return current[id] ? actionText + '（' + label(id) + '）' : actionText;
  }

  function editDialog({ onSave }) {
    const dialog = document.getElementById('shortcut-dialog');
    const settings = document.getElementById('shortcut-settings');
    const form = document.getElementById('shortcut-form');
    const feedback = document.getElementById('shortcut-feedback');
    const buttons = new Map();
    const modifierKeys = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'Fn']);
    let draft = { ...current };
    let recording = null;
    let suppressed = null;

    function announce(text = '', error = false) {
      feedback.textContent = text;
      feedback.classList.toggle('error', error);
    }

    function render() {
      for (const { id, label } of actions) {
        const { edit, clear } = buttons.get(id);
        const listening = recording === id;
        edit.textContent = listening ? '请按键…' : displayBinding(draft[id]);
        edit.setAttribute('aria-label', listening ? '正在录入' + label + '的快捷键' : '修改' + label + '的快捷键，当前为' + displayBinding(draft[id]));
        edit.setAttribute('aria-pressed', String(listening));
        clear.disabled = draft[id] === null;
      }
    }

    function stop(message) {
      recording = null;
      render();
      announce(message);
    }

    for (const { id, label } of actions) {
      const row = document.createElement('div');
      row.className = 'shortcut-setting';
      row.dataset.action = id;
      const name = document.createElement('span');
      name.textContent = label;
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'shortcut-binding';
      edit.dataset.binding = id;
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'shortcut-clear icon-button quiet';
      clear.textContent = '×';
      clear.setAttribute('aria-label', '清空' + label + '的快捷键');
      clear.title = '清空' + label + '的快捷键';
      edit.addEventListener('click', () => {
        if (recording === id) return stop('已取消录入。');
        recording = id;
        render();
        announce('按下一个单键或组合键，按 Esc 取消录入。');
      });
      edit.addEventListener('blur', () => {
        if (recording === id) stop();
      });
      clear.addEventListener('click', () => {
        draft[id] = null;
        stop('已清空，保存后生效。');
        edit.focus();
      });
      buttons.set(id, { edit, clear });
      row.append(name, edit, clear);
      settings.append(row);
    }

    form.addEventListener('keydown', event => {
      if (!recording && !(event.repeat && suppressed === (event.code || event.key))) return;
      if (event.key === 'Tab') {
        stop();
        return;
      }
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || modifierKeys.has(event.key)) return;
      suppressed = event.code || event.key;
      if (event.key === 'Escape') return stop('已取消录入。');
      const binding = fromEvent(event);
      if (!binding) return announce('这个按键无法用作快捷键。', true);
      const error = validate(byId.get(recording), binding, draft);
      if (error) return announce(error, true);
      draft[recording] = binding;
      stop('已录入 ' + displayBinding(binding) + '，保存后生效。');
    }, true);

    form.addEventListener('keyup', event => {
      if ((event.code || event.key) !== suppressed) return;
      suppressed = null;
      event.preventDefault();
      event.stopPropagation();
    }, true);

    document.getElementById('shortcut-reset').addEventListener('click', () => {
      draft = defaults();
      stop('已恢复默认，保存后生效。');
    });

    form.addEventListener('submit', event => {
      event.preventDefault();
      try { localStorage.setItem(storageKey, JSON.stringify(draft)); }
      catch { return announce('无法在本机保存设置。', true); }
      current = { ...draft };
      dialog.close();
      onSave();
    });

    return () => {
      draft = { ...current };
      suppressed = null;
      stop();
      dialog.showModal();
    };
  }

  window.OfflineShortcuts = { matches, matchPlayer, label, hint, editDialog };
})();
