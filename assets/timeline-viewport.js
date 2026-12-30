const minimumSpan = 1;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function createTimelineWindow({ duration, start = 0, span = duration }) {
  const length = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const width = Number.isFinite(span) ? clamp(span, Math.min(minimumSpan, length), length) : length;
  const first = Number.isFinite(start) ? clamp(start, 0, length - width) : 0;
  const last = first + width;
  return {
    duration: length, start: first, end: last, span: width,
    includes: time => Number.isFinite(time) && time >= first && time <= last,
    position: time => width ? clamp((time - first) / width, 0, 1) : 0,
    timeAt: ratio => first + clamp(ratio, 0, 1) * width,
    clip(start, end) {
      if (!width || !Number.isFinite(start) || !Number.isFinite(end) || end < start || end < first || start > last) return null;
      return { start: Math.max(first, start), end: Math.min(last, end) };
    }
  };
}

export function mountTimelineViewport({ zoomIn, zoomOut, first, last, getPosition, seekBoundary, onChange }) {
  let key;
  let available = false;
  let window = createTimelineWindow({ duration: 0 });

  function updateButtons() {
    const zoomed = window.span < window.duration;
    first.disabled = last.disabled = !available;
    zoomIn.disabled = !available || window.span <= minimumSpan;
    zoomOut.disabled = !available || !zoomed;
  }

  function setWindow(next) {
    if (next.start === window.start && next.span === window.span && next.duration === window.duration) return;
    window = next;
    updateButtons();
    onChange(window);
  }

  function zoom(factor) {
    if (!available) return;
    const duration = window.duration;
    const span = clamp(window.span * factor, Math.min(minimumSpan, duration), duration);
    setWindow(createTimelineWindow({ duration, start: getPosition() - span / 2, span }));
  }

  zoomIn.onclick = () => zoom(.5);
  zoomOut.onclick = () => zoom(2);
  first.onclick = () => { if (available) seekBoundary(false); };
  last.onclick = () => { if (available) seekBoundary(true); };
  updateButtons();

  return {
    getWindow: () => window,
    sync({ mediaKey, duration, canSeek, time }) {
      const length = duration || 0;
      const ready = Boolean(canSeek && length > 0);
      const availabilityChanged = available !== ready;
      available = ready;
      if (mediaKey !== key || length !== window.duration) {
        key = mediaKey;
        setWindow(createTimelineWindow({ duration: length }));
      } else if (ready && window.span < window.duration && !window.includes(time)) {
        const { span } = window;
        setWindow(createTimelineWindow({ duration: length, start: time - span / 2, span }));
      }
      if (availabilityChanged) updateButtons();
    }
  };
}
