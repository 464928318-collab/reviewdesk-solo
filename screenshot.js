(() => {
  'use strict';

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const lineWidth = ({ width, height }) => Math.max(2.5, Math.max(width, height) / 280);
  const strokeWidth = (canvas, mark) => lineWidth(canvas) * (mark.weight || 1);
  const brushRadius = (canvas, mark) => Math.max(7, Math.max(canvas.width, canvas.height) / 47) * (mark.weight || 1);
  const padding = canvas => Math.min(lineWidth(canvas), canvas.width / 4, canvas.height / 4);
  const isLine = tool => tool === 'line' || tool === 'arrow';
  const isStroke = tool => tool === 'pen' || tool === 'mosaic-brush';

  // Share the visible origin with the renderer, including labels placed near an edge.
  function textLayout(context, mark) {
    const { width, height } = context.canvas;
    const pad = padding(context.canvas);
    const lines = mark.text.split('\n');
    const fontSize = clamp(mark.fontSize ?? Math.max(16, Math.round(Math.min(width, height) * 0.048)), 1,
      Math.max(1, Math.min(400, (height - 2 * pad) / (lines.length * 1.25))));
    const font = '700 ' + fontSize + 'px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    const previous = context.font;
    context.font = font;
    const size = Math.min(Math.max(1, width - pad * 2), Math.max(1, ...lines.map(line => context.measureText(line).width)));
    context.font = previous;
    const block = fontSize * lines.length * 1.25;
    return {
      x: clamp(mark.start.x, pad, width - size - pad),
      y: clamp(mark.start.y, pad, height - block - pad),
      width: size, height: block, fontSize, font, lines
    };
  }

  function strokeBox(points) {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const {x, y} of points) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    return {left, right, top, bottom};
  }

  function handles(context, mark) {
    const { tool, start, end } = mark;
    if (tool === 'text') {
      const { x, y, width, height } = textLayout(context, mark);
      return [{ x: x + width, y: y + height, id: 'se' }];
    }
    if (isLine(tool)) return [{ ...start, id: 'start' }, { ...end, id: 'end' }];
    const {left, right, top, bottom} = strokeBox(mark.points || [start, end]);
    return [
      { x: left, y: top, id: 'nw' }, { x: right, y: top, id: 'ne' },
      { x: right, y: bottom, id: 'se' }, { x: left, y: bottom, id: 'sw' }
    ];
  }

  function projection(p, a, b) {
    const x = b.x - a.x, y = b.y - a.y;
    return clamp(((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1), 0, 1);
  }

  function near(p, a, b, tolerance) {
    const t = projection(p, a, b);
    return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y)) <= tolerance;
  }

  function touches(context, mark, p, tolerance, inside) {
    const { tool, start, end, points } = mark;
    if (tool === 'text') {
      const { x, y, width, height } = textLayout(context, mark);
      return p.x >= x - tolerance && p.x <= x + width + tolerance &&
        p.y >= y - tolerance && p.y <= y + height + tolerance;
    }
    const stroke = strokeWidth(context.canvas, mark);
    const margin = tolerance + stroke / 2;
    if (isLine(tool)) {
      if (near(p, start, end, margin)) return true;
      if (tool === 'line') return false;
      const dx = end.x - start.x, dy = end.y - start.y;
      const angle = Math.atan2(dy, dx), tip = Math.min(stroke * 5, Math.hypot(dx, dy) * 0.45);
      return [-Math.PI / 6, Math.PI / 6].some(offset => near(p, end, {
        x: end.x - tip * Math.cos(angle + offset), y: end.y - tip * Math.sin(angle + offset)
      }, margin));
    }
    if (isStroke(tool)) {
      const radius = tool === 'pen' ? margin : tolerance + brushRadius(context.canvas, mark);
      return points.some((point, i) => near(p, points[i - 1] || point, point, radius));
    }
    const x = Math.abs(p.x - (start.x + end.x) / 2), y = Math.abs(p.y - (start.y + end.y) / 2);
    const rx = Math.abs(end.x - start.x) / 2, ry = Math.abs(end.y - start.y) / 2;
    if (tool === 'ellipse') {
      const within = d => (x / (rx + d)) ** 2 + (y / (ry + d)) ** 2 <= 1;
      return within(margin) && (inside || Math.min(rx, ry) <= margin || !within(-margin));
    }
    return x <= rx + margin && y <= ry + margin &&
      (inside || tool === 'mosaic-box' || x >= rx - margin || y >= ry - margin);
  }

  function hitMark(context, marks, point, tolerance, selected = -1, inside = false) {
    if (marks[selected]) {
      let closest;
      let distance = tolerance;
      for (const handle of handles(context, marks[selected])) {
        const d = Math.hypot(handle.x - point.x, handle.y - point.y);
        if (d <= distance) {
          closest = handle.id;
          distance = d;
        }
      }
      if (closest) return { index: selected, handle: closest };
    }
    // A hollow frame must not prevent selecting a label or stroke underneath.
    let interior = null;
    for (let index = marks.length - 1; index >= 0; index--) {
      const mark = marks[index];
      if (touches(context, mark, point, tolerance, false)) return { index, handle: '' };
      if (!interior && (inside || index === selected) && (mark.tool === 'box' || mark.tool === 'ellipse')
        && touches(context, mark, point, tolerance, true)) interior = { index, handle: '' };
    }
    return interior;
  }

  function transformMark(context, mark, from, to, handle = '') {
    const { width, height } = context.canvas;
    const { start, end, tool } = mark;
    let dx = to.x - from.x, dy = to.y - from.y;
    if (!dx && !dy) return { ...mark };
    if (tool === 'text') {
      const box = textLayout(context, mark);
      const pad = padding(context.canvas);
      if (handle) {
        const scale = 1 + (dx * Math.abs(dx) / (box.width || box.height) + dy * Math.abs(dy) / box.height)
          / (Math.abs(dx) + Math.abs(dy));
        const fontSize = clamp(Math.round(box.fontSize * scale), 8, Math.min(400, Math.floor(height - 2 * pad)));
        return { ...mark, start: { x: box.x, y: box.y }, fontSize };
      }
      return { ...mark, start: {
        x: clamp(box.x + dx, pad, width - box.width - pad),
        y: clamp(box.y + dy, pad, height - box.height - pad)
      } };
    }
    if (!handle) {
      // Clamp the whole stroke once, so dragging into an edge never flattens it.
      for (const p of isStroke(tool) ? mark.points : [start, end]) {
        dx = clamp(dx, -p.x, width - p.x);
        dy = clamp(dy, -p.y, height - p.y);
      }
      const move = p => ({ x: p.x + dx, y: p.y + dy });
      const moved = { ...mark, start: move(start), end: move(end) };
      if (mark.points) moved.points = mark.points.map(move);
      return moved;
    }
    if (isStroke(tool)) {
      const { left, right, top, bottom } = strokeBox(mark.points);
      const fixedX = handle.endsWith('w') ? right : left;
      const fixedY = handle.startsWith('n') ? bottom : top;
      const x = handle.endsWith('w') ? left : right;
      const y = handle.startsWith('n') ? top : bottom;
      const scaleX = x === fixedX ? 1 : Math.max(0.02, (clamp(x + dx, 0, width) - fixedX) / (x - fixedX));
      const scaleY = y === fixedY ? 1 : Math.max(0.02, (clamp(y + dy, 0, height) - fixedY) / (y - fixedY));
      const points = mark.points.map(p => ({ x: fixedX + (p.x - fixedX) * scaleX, y: fixedY + (p.y - fixedY) * scaleY }));
      return { ...mark, points, start: points[0], end: points.at(-1) };
    }
    const a = { ...start }, b = { ...end };
    if (isLine(tool)) {
      const anchor = handle === 'start' ? a : b;
      anchor.x = clamp(anchor.x + dx, 0, width);
      anchor.y = clamp(anchor.y + dy, 0, height);
    } else {
      // Keep the opposite corner fixed even if the original drag went up or left.
      for (const [axis, delta, limit, low] of [['x', dx, width, handle[1] === 'w'], ['y', dy, height, handle[0] === 'n']]) {
        const [moving, fixed] = (a[axis] < b[axis]) === low ? [a, b] : [b, a];
        const gap = Math.min(1, Math.abs(a[axis] - b[axis]));
        moving[axis] = low ? clamp(moving[axis] + delta, 0, fixed[axis] - gap)
          : clamp(moving[axis] + delta, fixed[axis] + gap, limit);
      }
    }
    return { ...mark, start: a, end: b };
  }

  const icons = {
    select: 'M4 3l16 9-8 1-3 8z',
    box: 'M3 5h18v14H3z',
    line: 'M4 20L20 4',
    arrow: 'M4 20L20 4M10 4h10v10',
    ellipse: 'M22 12a10 8 0 1 1-20 0a10 8 0 1 1 20 0',
    pen: 'M3 20l4-1L21 5l-3-3L4 16zM14 6l3 3M12 21h9',
    text: 'M4 7V4h16v3M12 4v16m-4 0h8',
    'mosaic-box': 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18M6 4v4m6 2v4m6 2v4',
    'mosaic-brush': 'M10 13l8-10a2 2 0 0 1 3 3l-10 9M5 16h4v4H5zM2 12h3m3 0h1m-7 9h1',
    undo: 'M4 10h11a6 6 0 0 1 0 12h-4M4 10l6-6m-6 6l6 6',
    redo: 'M20 10H9a6 6 0 0 0 0 12h4M20 10l-6-6m6 6l-6 6',
    remove: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
    close: 'M6 6l12 12M6 18L18 6'
  };

  // Immutable marks let every completed gesture occupy one undo step, regardless of its duration.
  function markHistory(marks) {
    const past = [], future = [];
    function restore(from, to) {
      if (!from.length) return;
      to.push(marks.slice());
      marks.splice(0, marks.length, ...from.pop());
    }
    return {
      record() {
        future.length = 0;
        if (past.length >= 100) past.shift();
        past.push(marks.slice());
      },
      undo: () => restore(past, future),
      redo: () => restore(future, past),
      get canUndo() { return past.length > 0; },
      get canRedo() { return future.length > 0; }
    };
  }

  function drawSelection(context, mark, unit) {
    const grips = handles(context, mark);
    context.save();
    context.strokeStyle = '#b4f9ea';
    context.shadowColor = '#121918';
    context.shadowBlur = 3 * unit;
    context.lineWidth = 1.4 * unit;
    context.setLineDash([4 * unit, 3 * unit]);
    let rect;
    if (mark.tool === 'text') rect = textLayout(context, mark);
    else if (grips.length === 4) {
      rect = { ...grips[0], width: grips[2].x - grips[0].x, height: grips[2].y - grips[0].y };
    }
    if (rect) context.strokeRect(rect.x - unit * 3, rect.y - unit * 3, rect.width + unit * 6, rect.height + unit * 6);
    context.setLineDash([]);
    context.fillStyle = '#e6fff9';
    context.strokeStyle = '#184d44';
    for (const point of grips) {
      context.beginPath();
      context.arc(point.x, point.y, 4.5 * unit, 0, Math.PI * 2);
      context.fill();
      context.stroke();
    }
    context.restore();
  }

  function traceBrush(context, points, radius) {
    for (const [index, point] of points.entries()) {
      context.moveTo(point.x + radius, point.y);
      context.arc(point.x, point.y, radius, 0, Math.PI * 2);
      if (!index) continue;
      const previous = points[index - 1];
      const dx = point.x - previous.x;
      const dy = point.y - previous.y;
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      const offsetX = -dy * radius / length;
      const offsetY = dx * radius / length;
      context.moveTo(previous.x + offsetX, previous.y + offsetY);
      context.lineTo(previous.x - offsetX, previous.y - offsetY);
      context.lineTo(point.x - offsetX, point.y - offsetY);
      context.lineTo(point.x + offsetX, point.y + offsetY);
      context.closePath();
    }
  }

  function paintMosaic(context, mark, mosaic) {
    const { width, height } = context.canvas;
    const { tool, start, end, points } = mark;
    context.save();
    context.beginPath();
    if (tool === 'mosaic-box') {
      context.rect(Math.min(start.x, end.x), Math.min(start.y, end.y), Math.abs(end.x - start.x), Math.abs(end.y - start.y));
    } else {
      traceBrush(context, points, brushRadius(context.canvas, mark));
    }
    mosaic.drawImage(context.canvas, 0, 0, mosaic.canvas.width, mosaic.canvas.height);
    context.clip();
    context.imageSmoothingEnabled = false;
    context.drawImage(mosaic.canvas, 0, 0, width, height);
    context.restore();
  }

  function paintMark(context, mark, mosaic) {
    const { tool, color, start, end } = mark;
    if (tool === 'mosaic-box' || tool === 'mosaic-brush') {
      paintMosaic(context, mark, mosaic);
      return;
    }
    const lineWidth = strokeWidth(context.canvas, mark);
    context.save();
    context.lineWidth = lineWidth;
    context.lineCap = context.lineJoin = 'round';
    context.strokeStyle = color;
    context.fillStyle = color;
    context.shadowColor = '#0009';
    context.shadowBlur = lineWidth;
    if (tool === 'box') {
      context.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
    } else if (tool === 'ellipse') {
      context.beginPath();
      context.ellipse(
        (start.x + end.x) / 2, (start.y + end.y) / 2,
        Math.abs(end.x - start.x) / 2, Math.abs(end.y - start.y) / 2,
        0, 0, Math.PI * 2
      );
      context.stroke();
    } else if (tool === 'line' || tool === 'arrow') {
      context.beginPath();
      context.moveTo(start.x, start.y);
      context.lineTo(end.x, end.y);
      if (tool === 'arrow') {
        const length = Math.hypot(end.x - start.x, end.y - start.y);
        const angle = Math.atan2(end.y - start.y, end.x - start.x);
        const tip = Math.min(lineWidth * 5, length * 0.45);
        for (const offset of [-Math.PI / 6, Math.PI / 6]) {
          context.moveTo(end.x, end.y);
          context.lineTo(end.x - tip * Math.cos(angle + offset), end.y - tip * Math.sin(angle + offset));
        }
      }
      context.stroke();
    } else if (tool === 'pen') {
      context.beginPath();
      if (mark.points.length === 1) {
        context.arc(start.x, start.y, lineWidth / 2, 0, Math.PI * 2);
        context.fill();
      } else {
        context.moveTo(start.x, start.y);
        for (const point of mark.points.slice(1)) context.lineTo(point.x, point.y);
        context.stroke();
      }
    } else {
      const { x, y, width: available, font, fontSize, lines } = textLayout(context, mark);
      context.font = font;
      context.textBaseline = 'top';
      context.shadowBlur = 0;
      context.lineWidth = Math.max(2, fontSize * 0.13);
      context.strokeStyle = '#151719';
      lines.forEach((line, index) => {
        const top = y + index * fontSize * 1.25;
        context.strokeText(line, x, top, available);
        context.fillText(line, x, top, available);
      });
    }
    context.restore();
  }

  const tools = [
    ['select', '选择与移动', 'V'],
    ['box', '方框', '1'],
    ['line', '直线', '2'],
    ['arrow', '箭头', '3'],
    ['ellipse', '圆形', '4'],
    ['pen', '画笔', '5'],
    ['text', '文字', '6'],
    ['mosaic-box', '矩形马赛克', '7'],
    ['mosaic-brush', '马赛克笔', '8'],
  ];
  const colors = [
    ['#ff626b', '红色'], ['#ffda72', '黄色'], ['#71efd0', '薄荷色'], ['#ffffff', '白色'],
  ];
  const weights = [[0.55, '细'], [1, '中'], [1.85, '粗']];
  const svg = id => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[id]}"/></svg>`;
  const isImage = value => /^data:image\/(?:jpeg|png|webp);base64,/i.test(value ?? '');
  function open({ video, existing, markup, onSave }) {
    if (document.querySelector('.shot-editor[open]')) return false;
    const editable = isImage(existing) && markup?.version === 1 && isImage(markup.base) && Array.isArray(markup.marks);
    const source = editable ? markup.base : existing;
    if (!isImage(source) && !video?.videoWidth) throw Error('视频画面还在加载，请稍后截图。');
    video?.pause();
    const lastFocus = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'shot-editor';
    dialog.setAttribute('aria-labelledby', 'shot-editor-title');
    dialog.innerHTML = `
      <header class="shot-editor-header">
        <h2 id="shot-editor-title">截图标注</h2><span class="shot-editor-counter"></span>
        <button type="button" class="shot-action" aria-label="关闭截图标注" title="关闭截图标注" data-close>${svg('close')}</button>
      </header>
      <div class="shot-editor-content">
        <div class="shot-editor-stage" hidden>
          <canvas tabindex="0" aria-label="正在标注的视频画面" aria-describedby="shot-editor-status"></canvas>
          <textarea class="shot-editor-text" aria-label="标注文字" placeholder="输入标注文字" rows="2" maxlength="200" hidden></textarea>
        </div>
      </div>
      <div class="shot-editor-toolbar" role="toolbar" aria-label="标注工具">
        <div class="shot-editor-tools" role="group" aria-label="工具">
          ${tools.map(([key, label, binding]) => `<button type="button" class="shot-action" data-tool="${key}" aria-pressed="${key === 'arrow'}" aria-label="${label}" title="${label}（${binding}）">${svg(key)}</button>`).join('')}
        </div>
        <div class="shot-editor-style">
          <div class="shot-editor-colors" role="group" aria-label="标注颜色">
            ${colors.map(([color, label], index) => `<button type="button" class="shot-editor-swatch" style="--swatch:${color}" data-color="${color}" aria-label="${label}" title="${label}" aria-pressed="${index === 0}"></button>`).join('')}
          </div>
          <div class="shot-editor-weights" role="group" aria-label="线条粗细">
            ${weights.map(([value, label]) => `<button type="button" style="--weight:${value}" data-weight="${value}" aria-label="${label}线" title="${label}线" aria-pressed="${value === 1}"></button>`).join('')}
          </div>
        </div>
        <div class="shot-editor-actions" role="group" aria-label="编辑标注">
          <button type="button" class="shot-action" data-undo aria-label="撤销" disabled>${svg('undo')}</button>
          <button type="button" class="shot-action" data-redo aria-label="重做" title="重做（⌘ / Ctrl + Shift + Z）" disabled>${svg('redo')}</button>
          <button type="button" class="shot-action" data-remove aria-label="删除标注" title="删除选中的标注（Delete）" disabled>${svg('remove')}</button>
          <button type="button" data-reset disabled>清空标注</button>
        </div>
      </div>
      <footer class="shot-editor-footer">
        <p class="shot-editor-status" id="shot-editor-status" role="status">正在读取画面…</p>
        <button type="button" data-close>取消</button>
        <button type="button" class="shot-editor-save" data-save disabled>使用截图</button>
      </footer>`;
    const find = selector => dialog.querySelector(selector);
    const stage = find('.shot-editor-stage');
    const canvas = find('canvas');
    const context = canvas.getContext('2d');
    const base = document.createElement('canvas');
    const mosaic = document.createElement('canvas').getContext('2d', {alpha:false});
    const input = find('textarea');
    const status = find('.shot-editor-status');
    const counter = find('.shot-editor-counter');
    const undo = find('[data-undo]');
    const redo = find('[data-redo]');
    const remove = find('[data-remove]');
    const reset = find('[data-reset]');
    const save = find('[data-save]');
    const controller = new AbortController();
    const marks = editable ? markup.marks.slice() : [];
    const history = markHistory(marks);
    const unit = () => canvas.width / (canvas.getBoundingClientRect().width || canvas.width);
    let selected = -1;
    let gesture = null;
    let writing = null;
    let tool = marks.length ? 'select' : 'arrow';
    let color = colors[0][0];
    let weight = 1;
    undo.title = OfflineShortcuts.hint('undo-screenshot', '撤销截图标注');

    function draw(exporting = false) {
      if (stage.hidden) return;
      context.drawImage(base, 0, 0);
      for (let i = 0; i < marks.length; i++) {
        if (writing?.index === i) continue;
        paintMark(context, gesture?.index === i ? gesture.preview : marks[i], mosaic);
      }
      if (gesture?.index === -1) paintMark(context, gesture.preview, mosaic);
      if (!exporting && selected >= 0 && !writing) {
        drawSelection(context, gesture?.preview || marks[selected], unit());
      }
    }

    function update(index = -1) {
      selected = index;
      const mark = marks[index];
      const current = mark?.tool || tool;
      const mask = current.startsWith('mosaic');
      if (mark) {
        if (!mask) color = mark.color;
        weight = mark.weight || 1;
      }
      dialog.querySelectorAll('[data-color],[data-weight],[data-tool]').forEach(control => {
        const attr = control.dataset;
        control.disabled = attr.color ? mask : attr.weight ? ['mosaic-box','text'].includes(current) : false;
        control.setAttribute('aria-pressed', String(attr.color === color || Number(attr.weight) === weight || attr.tool === tool));
      });
      undo.disabled = !history.canUndo;
      redo.disabled = !history.canRedo;
      remove.disabled = !mark;
      reset.disabled = !marks.length;
      counter.textContent = marks.length ? `${marks.length} 个标注` : '';
      if (!stage.hidden) status.textContent = writing ? 'Enter 确认 · Shift + Enter 换行 · Esc 取消' :
        mark?.tool === 'text' ? '双击改字 · 拖右下角调字号 · Delete 删除' :
        mark ? '拖动移位 · 拖控制点调整大小 · Delete 删除' :
        tool === 'text' ? '点击画面输入文字 · 双击文字修改' :
        tool === 'select' ? '点击标注可选中 · 拖动移位 · 方向键微调' :
        mask ? '在要遮挡的位置拖动 · 使用截图前请核对遮挡效果' :
        '拖动绘制 · 点击标注可调整 · 按住 Option / Alt 可重叠绘制';
      draw();
    }

    function showFrame(frame, width, height) {
      if (!dialog.open) return;
      const scale = Math.min(1, 1600 / Math.max(width, height));
      canvas.width = base.width = Math.max(1, Math.round(width * scale));
      canvas.height = base.height = Math.max(1, Math.round(height * scale));
      const blockSize = Math.max(8, Math.round(Math.max(canvas.width, canvas.height) / 65));
      mosaic.canvas.width = Math.ceil(canvas.width / blockSize);
      mosaic.canvas.height = Math.ceil(canvas.height / blockSize);
      mosaic.imageSmoothingQuality = 'high';
      stage.style.setProperty('--shot-ratio', canvas.width / canvas.height);
      const baseContext = base.getContext('2d', {alpha:false});
      baseContext.imageSmoothingQuality = 'high';
      try {
        baseContext.drawImage(frame, 0, 0, base.width, base.height);
        stage.hidden = false;
        save.disabled = false;
        update();
      } catch {
        status.textContent = '读取画面失败，请关闭后重试。';
        save.disabled = true;
      }
    }

    function finishText(cancel = false) {
      if (!writing) return;
      const { index, mark } = writing;
      const value = input.value.trim();
      writing = null;
      input.hidden = true;
      input.value = '';
      if (!cancel && value && mark.text !== value) {
        history.record();
        const next = { ...mark, text:value };
        if (index === -1) marks.push(next);
        else marks[index] = next;
        update(index === -1 ? marks.length - 1 : index);
      } else update(index);
    }

    function startText(point, index = -1) {
      const mark = marks[index] || {tool:'text', start:point, text:'', color};
      writing = {index, mark};
      input.value = mark.text;
      input.style.left = `min(${point.x / canvas.width * 100}%, max(0px, calc(100% - 15rem)))`;
      input.style.top = `min(${point.y / canvas.height * 100}%, max(0px, calc(100% - 4rem)))`;
      input.hidden = false;
      input.focus();
      input.select();
      update(index);
    }

    function pointAt(event) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: clamp((event.clientX - rect.left) / rect.width * canvas.width, 0, canvas.width),
        y: clamp((event.clientY - rect.top) / rect.height * canvas.height, 0, canvas.height),
      };
    }

    function pick(event) {
      if (event.altKey) return null;
      return hitMark(context, marks, pointAt(event), unit() * (event.pointerType === 'touch' ? 12 : 7), selected, tool === 'select');
    }

    function switchTool(next) {
      finishText();
      tool = next;
      canvas.style.cursor = next === 'select' ? 'default' : next === 'text' ? 'text' : 'crosshair';
      update();
    }

    canvas.addEventListener('pointerdown', event => {
      if (event.isPrimary === false || event.button !== 0 || gesture) return;
      event.preventDefault();
      finishText();
      canvas.focus({preventScroll:true});
      const point = pointAt(event);
      const hit = pick(event);
      update(hit?.index ?? -1);
      if (!hit && tool === 'select') return;
      if (!hit && tool === 'text') return startText(point);
      const preview = hit ? marks[hit.index] : {tool, start:point, end:point, color, weight};
      if (!hit && isStroke(tool)) preview.points = [point];
      canvas.setPointerCapture(event.pointerId);
      gesture = {id:event.pointerId, index:hit?.index ?? -1, handle:hit?.handle, from:point, preview};
    });

    function move(point) {
      const {index, from, handle, preview} = gesture;
      if (index !== -1) {
        gesture.preview = transformMark(context, marks[index], from, point, handle);
      } else if (point.x !== preview.end.x || point.y !== preview.end.y) {
        preview.end = point;
        if (preview.points) preview.points.push(point);
      }
    }

    canvas.addEventListener('pointermove', event => {
      if (!gesture) {
        const hit = pick(event);
        canvas.style.cursor = hit?.handle ? (['ne','sw'].includes(hit.handle) ? 'nesw-resize' : 'nwse-resize') :
          hit ? 'move' : tool === 'select' ? 'default' : tool === 'text' ? 'text' : 'crosshair';
      } else if (gesture.id === event.pointerId) {
        if (gesture.index === -1 && gesture.preview.points) {
          for (const sample of event.getCoalescedEvents?.() || []) move(pointAt(sample));
        }
        move(pointAt(event));
        draw();
      }
    });

    function discard() {
      const id = gesture?.id;
      gesture = null;
      if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    }
    canvas.addEventListener('pointerup', event => {
      if (!gesture || gesture.id !== event.pointerId) return;
      const point = pointAt(event);
      move(point);
      const {preview, index, from} = gesture;
      discard();
      const dx = point.x - from.x, dy = point.y - from.y;
      const moved = Math.hypot(dx, dy) >= unit();
      if (index >= 0) {
        if (moved) {
          history.record();
          marks[index] = preview;
        }
        update(index);
      } else if (preview.points || (moved && (isLine(tool) || (Math.abs(dx) >= 1 && Math.abs(dy) >= 1)))) {
        history.record();
        marks.push(preview);
        update(marks.length - 1);
      } else update();
    });
    for (const event of ['pointercancel','lostpointercapture']) {
      canvas.addEventListener(event, e => {
        if (gesture?.id !== e.pointerId) return;
        discard();
        update(selected);
      });
    }
    canvas.addEventListener('dblclick', event => {
      const hit = pick(event);
      if (!hit || marks[hit.index].tool !== 'text') return;
      const {x,y} = textLayout(context, marks[hit.index]);
      startText({x,y}, hit.index);
    });
    input.addEventListener('blur', () => finishText());
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        finishText(event.key === 'Escape');
        canvas.focus({preventScroll:true});
      }
    });

    for (const button of dialog.querySelectorAll('[data-tool]')) {
      button.addEventListener('click', () => switchTool(button.dataset.tool));
    }
    for (const button of dialog.querySelectorAll('[data-color],[data-weight]')) {
      button.addEventListener('click', () => {
        const prop = button.dataset.color ? 'color' : 'weight';
        const value = button.dataset.color || Number(button.dataset.weight);
        if (prop === 'color') color = value;
        else weight = value;
        if (selected >= 0 && marks[selected][prop] !== value) {
          history.record();
          marks[selected] = {...marks[selected], [prop]:value};
        }
        update(selected);
      });
    }
    for (const button of dialog.querySelectorAll('[data-close]')) {
      button.addEventListener('click', () => dialog.close());
    }
    undo.addEventListener('click', () => {discard(); history.undo(); update();});
    redo.addEventListener('click', () => {discard(); history.redo(); update();});
    remove.addEventListener('click', () => {
      if (selected < 0) return;
      discard();
      history.record();
      marks.splice(selected, 1);
      update();
    });
    reset.addEventListener('click', () => {
      discard();
      history.record();
      marks.length = 0;
      update();
    });
    dialog.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.target === input || event.isComposing || event.defaultPrevented) return;
      const key = event.key;
      const dir = { ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1] }[key];
      if (key === 'Escape' && (gesture || selected >= 0)) {
        discard();
        update();
      } else if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.code === 'KeyZ') {
        if (!event.repeat) redo.click();
      } else if (OfflineShortcuts.matches(event, 'undo-screenshot')) {
        if (!event.repeat) undo.click();
      } else if (event.metaKey || event.ctrlKey || event.altKey || gesture) return;
      else if ((key === 'Backspace' || key === 'Delete') && selected >= 0) remove.click();
      else if (dir && selected >= 0) {
        const step = event.shiftKey ? 10 : 1;
        history.record();
        marks[selected] = transformMark(context, marks[selected], {x:0,y:0}, {x:dir[0]*step,y:dir[1]*step});
        update(selected);
      } else if (key === 'Enter' && event.target === canvas && marks[selected]?.tool === 'text') {
        const {x,y} = textLayout(context, marks[selected]);
        startText({x,y}, selected);
      } else {
        const action = tools.find(([, , binding]) => binding === key.toUpperCase());
        if (!action) return;
        switchTool(action[0]);
      }
      event.preventDefault();
    });

    save.addEventListener('click', async () => {
      discard();
      finishText();
      save.disabled = true;
      try {
        // Store only the flattened image in the shareable note. Local layers are a separate value.
        draw(true);
        const raw = isImage(source) ? source : base.toDataURL('image/jpeg', 0.94);
        const image = marks.length ? canvas.toDataURL('image/jpeg', 0.92) : raw;
        const layers = marks.length ? {version:1, base:raw, marks:marks.slice()} : null;
        await onSave(image, layers);
        if (dialog.open) dialog.close();
      } catch (error) {
        draw();
        status.textContent = error?.message || '保存截图失败，请重试。';
        save.disabled = false;
      }
    });
    dialog.addEventListener('close', () => {
      controller.abort();
      dialog.remove();
      if (lastFocus?.isConnected) lastFocus.focus({preventScroll:true});
    });
    document.body.append(dialog);
    dialog.showModal();
    find(`[data-tool="${tool}"]`).focus({preventScroll:true});
    if (isImage(source)) {
      const image = new Image();
      image.addEventListener('load', () => showFrame(image, image.naturalWidth, image.naturalHeight), {once:true, signal:controller.signal});
      image.addEventListener('error', () => {status.textContent = '截图加载失败，请关闭后重新截图。';}, {once:true, signal:controller.signal});
      image.src = source;
    } else {
      let captured = false;
      const capture = () => {
        if (captured || video.seeking || video.readyState < 2) return;
        captured = true;
        showFrame(video, video.videoWidth, video.videoHeight);
      };
      for (const type of ['seeked','loadeddata','canplay']) video.addEventListener(type, capture, {signal:controller.signal});
      video.addEventListener('error', () => {status.textContent = '无法读取这帧画面，请关闭后重新截图。';}, {once:true, signal:controller.signal});
      capture();
    }
    return true;
  }

  window.OfflineScreenshot = { open };
})();
