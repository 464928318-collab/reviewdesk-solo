function boundary(entries, position, inclusive) {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const start = entries[mid].start;
    if (start < position || (inclusive && start === position)) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function createTimelineFollowIndex(entries) {
  const sorted = entries.filter(entry => Number.isFinite(entry.start)).sort((a, b) => a.start - b.start);
  // For marks sharing a frame, select the first one in the current list's order.
  const starts = sorted.filter((entry, i) => i === 0 || entry.start !== sorted[i - 1].start);
  const ranges = sorted.filter(({ start, end }) => Number.isFinite(end) && end > start);
  const maxEnds = [];
  for (const [i, { end }] of ranges.entries()) maxEnds.push(Math.max(end, maxEnds[i - 1] ?? -Infinity));

  return {
    across(previous, current) {
      if (previous === current || !starts.length) return;
      const forward = current > previous;
      const edge = boundary(starts, current, forward);
      const i = forward ? edge - 1 : edge;
      const entry = starts[i];
      if (entry && (forward ? entry.start > previous : entry.start < previous)) return entry;
    },
    at(position) {
      const start = starts[boundary(starts, position, false)];
      if (start?.start === position) return start;
      for (let index = boundary(ranges, position, true) - 1; index >= 0 && maxEnds[index] >= position; index--) {
        const range = ranges[index];
        if (range.end < position) continue;
        // Overlapping ranges favor the latest start, then the same stable list order.
        const first = boundary(ranges, range.start, false);
        for (let i = first; i <= index; i++) if (ranges[i].end >= position) return ranges[i];
      }
    },
    rangesBetween(from, to = from) {
      const first = Math.min(from, to);
      const last = Math.max(from, to);
      const hits = [];
      for (let index = boundary(ranges, last, true) - 1; index >= 0 && maxEnds[index] >= first; index--) {
        if (ranges[index].end >= first) hits.push(ranges[index]);
      }
      return hits;
    }
  };
}
