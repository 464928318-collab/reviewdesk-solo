(() => {
  'use strict';

  const sampleLimit = 96;
  const matchLimit = 0.10;
  const timeTolerance = 0.001;
  const validTime = (time, duration) => Number.isFinite(time) && time >= 0 && time <= duration;

  function distance(a, b) {
    let difference = 0;
    for (let index = 0; index < a.length; index++) difference += Math.abs(a[index] - b[index]);
    return difference / a.length;
  }

  function mediaEvent(video, type, action, signal) {
    return new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        video.removeEventListener(type, done);
        video.removeEventListener('error', failed);
        signal.removeEventListener('abort', aborted);
        if (error) reject(error);
        else resolve();
      };
      const done = () => finish();
      const failed = () => finish(new Error('无法读取这段视频的画面。'));
      const aborted = () => finish(signal.reason || new DOMException('已取消画面对齐。', 'AbortError'));
      const timer = setTimeout(() => finish(new Error('视频画面取样超时。')), 10_000);
      video.addEventListener(type, done);
      video.addEventListener('error', failed);
      signal.addEventListener('abort', aborted);
      if (signal.aborted) {
        aborted();
      } else {
        try { action(); } catch (error) { finish(error); }
      }
    });
  }

  function makeSampler(url, signal) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const canvas = document.createElement('canvas');
    canvas.width = 12;
    canvas.height = 8;
    const context = canvas.getContext('2d', { willReadFrequently: true });

    return {
      ready: () => mediaEvent(video, 'loadeddata', () => { video.src = url; }, signal),
      async read(time) {
        signal.throwIfAborted();
        if (Math.abs(video.currentTime - time) > 0.0001) {
          await mediaEvent(video, 'seeked', () => { video.currentTime = time; }, signal);
        }
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let average = 0;
        for (let pixel = 0; pixel < pixels.length; pixel += 4) {
          average += (pixels[pixel] + pixels[pixel + 1] + pixels[pixel + 2]) / 765;
        }
        average /= pixels.length / 4;
        const signature = new Float32Array(canvas.width * canvas.height * 3);
        let index = 0;
        for (let pixel = 0; pixel < pixels.length; pixel += 4) {
          for (let channel = 0; channel < 3; channel++) signature[index++] = pixels[pixel + channel] / 255 - average * 0.45;
        }
        return { time, signature };
      },
      close() {
        video.removeAttribute('src');
        video.load();
      },
    };
  }

  // Match the two clips by comparing their normalized frame signatures in sequence.
  function findRuns(current, old) {
    const columns = old.length + 1;
    const cells = (current.length + 1) * columns;
    const scores = new Float32Array(cells);
    const directions = new Uint8Array(cells);
    const differences = new Float32Array(current.length * old.length);
    const differenceAt = (i, j) => differences[i * old.length + j];
    for (let i = 1; i <= current.length; i++) {
      for (let j = 1; j <= old.length; j++) {
        const k = i * columns + j;
        const difference = distance(current[i - 1].signature, old[j - 1].signature);
        differences[(i - 1) * old.length + j - 1] = difference;
        const match = scores[k - columns - 1] + matchLimit - difference;
        if (difference < matchLimit && match > Math.max(scores[k - columns], scores[k - 1]) + 0.00001) {
          scores[k] = match;
          directions[k] = 1;
        } else if (scores[k - columns] >= scores[k - 1]) {
          scores[k] = scores[k - columns];
          directions[k] = 2;
        } else {
          scores[k] = scores[k - 1];
        }
      }
    }
    const pairs = [];
    for (let i = current.length, j = old.length; i && j;) {
      const direction = directions[i * columns + j];
      if (direction === 1) pairs.push([--i, --j]);
      else if (direction === 2) i--;
      else j--;
    }

    const runs = [];
    for (const [currentIndex, oldIndex] of pairs.reverse()) {
      const last = runs.at(-1);
      if (last && last.current + last.length === currentIndex && last.old + last.length === oldIndex) last.length++;
      else runs.push({ current: currentIndex, old: oldIndex, length: 1 });
    }

    function scoreRun(startCurrent, startOld, length) {
      let total = 0;
      for (let offset = 0; offset < length; offset++) {
        const score = differenceAt(startCurrent + offset, startOld + offset);
        if (score >= matchLimit + 0.018) return Infinity;
        total += score;
      }
      return total / length;
    }

    function unambiguous(run) {
      const { current: startCurrent, old: startOld, length } = run;
      if (length < 2) return false;
      const score = scoreRun(startCurrent, startOld, length);
      if (score > 0.078) return false;
      let changed = false;
      for (let offset = 1; offset < length; offset++) {
        const currentDelta = distance(current[startCurrent + offset - 1].signature, current[startCurrent + offset].signature);
        const oldDelta = distance(old[startOld + offset - 1].signature, old[startOld + offset].signature);
        if (Math.min(currentDelta, oldDelta) >= 0.022) changed = true;
      }
      if (!changed) return false;
      const alternativeLimit = score + 0.010;
      for (let index = 0; index + length <= old.length; index++) {
        if (index !== startOld && scoreRun(startCurrent, index, length) <= alternativeLimit) return false;
      }
      for (let index = 0; index + length <= current.length; index++) {
        if (index !== startCurrent && scoreRun(index, startOld, length) <= alternativeLimit) return false;
      }
      return true;
    }

    const matches = runs.filter(unambiguous);
    const usedCurrent = new Set();
    const usedOld = new Set();
    const reserve = run => {
      for (let index = 0; index < run.length; index++) {
        usedCurrent.add(run.current + index);
        usedOld.add(run.old + index);
      }
    };
    matches.forEach(reserve);

    // A moved shot can fall outside the best chronological sequence.
    for (let i = 0; i + 1 < current.length; i++) {
      if (usedCurrent.has(i) || usedCurrent.has(i + 1)) continue;
      let best;
      for (let j = 0; j + 1 < old.length; j++) {
        let length = 0;
        while (i + length < current.length && j + length < old.length &&
          !usedCurrent.has(i + length) && !usedOld.has(j + length) && differenceAt(i + length, j + length) < 0.065) {
          length++;
        }
        if (length >= 2 && length > (best?.length || 0)) best = { current: i, old: j, length };
      }
      if (!best || !unambiguous(best)) continue;
      matches.push(best);
      reserve(best);
      i += best.length - 1;
    }
    return matches.sort((a, b) => a.current - b.current);
  }

  function regionFor(run, current, old, step, currentDuration, oldDuration) {
    const startCurrent = current[run.current].time;
    const endCurrent = current[run.current + run.length - 1].time;
    const startOld = old[run.old].time;
    const endOld = old[run.old + run.length - 1].time;
    const leading = run.current === 0 && run.old === 0 ? Math.min(startCurrent, startOld) : 0;
    const endsTogether = run.current + run.length === current.length && run.old + run.length === old.length;
    const trailing = endsTogether && Math.abs((currentDuration - endCurrent) - (oldDuration - endOld)) < step / 3
      ? Math.min(currentDuration - endCurrent, oldDuration - endOld) : 0;
    const region = {
      start: startCurrent - leading, end: endCurrent + trailing,
      oldStart: startOld - leading, oldEnd: endOld + trailing,
    };
    let strongest = 0.085;
    let transition;
    for (let offset = 1; offset < run.length; offset++) {
      const i = run.current + offset;
      const j = run.old + offset;
      const strength = Math.min(distance(current[i - 1].signature, current[i].signature),
        distance(old[j - 1].signature, old[j].signature));
      if (strength > strongest) {
        strongest = strength;
        transition = [[current[i - 1], current[i]], [old[j - 1], old[j]]];
      }
    }
    return { region, transition };
  }

  async function refineEdge(sampler, [before, after]) {
    let left = before.time;
    let right = after.time;
    for (let pass = 0; pass < 7 && right - left > 0.012; pass++) {
      const { signature } = await sampler.read((left + right) / 2);
      if (distance(signature, before.signature) < distance(signature, after.signature)) left = (left + right) / 2;
      else right = (left + right) / 2;
    }
    return (left + right) / 2;
  }

  async function analyze({ currentUrl, oldUrl, currentDuration, oldDuration, signal, onProgress }) {
    signal?.throwIfAborted();
    if (!currentUrl?.startsWith('blob:') || !oldUrl?.startsWith('blob:')) throw new Error('请先选取两版的本地视频。');
    if (![currentDuration, oldDuration].every(duration => Number.isFinite(duration) && duration > 0)) {
      throw new Error('正在读取视频时长，请稍后再对齐。');
    }
    if (currentUrl === oldUrl && currentDuration === oldDuration) {
      onProgress?.({ phase: 'complete', percent: 100 });
      return { regions: [{ start: 0, end: currentDuration, oldStart: 0, oldEnd: oldDuration }], currentDuration, oldDuration, coverage: 1 };
    }

    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const durations = [currentDuration, oldDuration];
    const step = Math.max(0.30, Math.max(...durations) / sampleLimit);
    const times = durations.map(duration => {
      const list = [];
      for (let time = Math.min(step / 2, duration / 2); time < duration; time += step) list.push(time);
      return list;
    });
    const total = times[0].length + times[1].length;
    const samplers = [currentUrl, oldUrl].map(url => makeSampler(url, controller.signal));
    let sampled = 0;
    try {
      onProgress?.({ phase: 'sampling', percent: 0 });
      const [current, old] = await Promise.all(samplers.map(async (sampler, index) => {
        const result = [];
        await sampler.ready();
        for (const time of times[index]) {
          result.push(await sampler.read(time));
          onProgress?.({ phase: 'sampling', percent: Math.floor(++sampled * 87 / total) });
        }
        return result;
      }));
      controller.signal.throwIfAborted();
      const runs = findRuns(current, old).map(run => regionFor(run, current, old, step, currentDuration, oldDuration));
      const refinable = runs.filter(run => run.transition).slice(0, 8);
      for (const [index, entry] of refinable.entries()) {
        onProgress?.({ phase: 'refining', percent: 88 + Math.floor(index * 11 / refinable.length) });
        const result = await Promise.allSettled(entry.transition.map((pair, side) => refineEdge(samplers[side], pair)));
        controller.signal.throwIfAborted();
        if (result.some(item => item.status === 'rejected')) continue;
        const offset = result[1].value - result[0].value;
        const region = entry.region;
        region.start = Math.max(region.start, -offset);
        region.end = Math.min(region.end, oldDuration - offset);
        region.oldStart = region.start + offset;
        region.oldEnd = region.end + offset;
      }
      const regions = runs.map(run => run.region).filter(region => region.end > region.start && region.oldEnd > region.oldStart);
      const coverage = Math.min(1, regions.reduce((totalDuration, region) => totalDuration + region.end - region.start, 0) / currentDuration);
      onProgress?.({ phase: 'complete', percent: 100 });
      return { regions, currentDuration, oldDuration, coverage };
    } finally {
      signal?.removeEventListener('abort', abort);
      controller.abort();
      samplers.forEach(sampler => sampler.close());
    }
  }

  function manualRanges(points, { currentDuration, oldDuration }) {
    const ordered = points.filter(point => validTime(point?.time, currentDuration) && validTime(point?.old, oldDuration))
      .sort((a, b) => a.time - b.time);
    const routes = [];
    const singles = [];
    let previous;
    let route;
    for (const point of ordered) {
      if (point.time === previous?.time && point.old === previous.old) continue;
      singles.push({ start: point.time, end: point.time, oldStart: point.old, oldEnd: point.old });
      if (point.time > previous?.time && point.old > previous.old) {
        if (!route) {
          route = [];
          routes.push(route);
        }
        route.push({ start: previous.time, end: point.time, oldStart: previous.old, oldEnd: point.old });
      } else {
        route = undefined;
      }
      previous = point;
    }
    return { routes, singles };
  }

  function project(regions, start, end, reversed) {
    return regions.flatMap(region => {
      const [from, to, targetFrom, targetTo] = reversed
        ? [region.oldStart, region.oldEnd, region.start, region.end]
        : [region.start, region.end, region.oldStart, region.oldEnd];
      if (start < from - timeTolerance || end > to + timeTolerance) return [];
      const rate = to > from ? (targetTo - targetFrom) / (to - from) : 1;
      return [{ start: targetFrom + Math.max(0, Math.min(to - from, start - from)) * rate,
        end: targetFrom + Math.max(0, Math.min(to - from, end - from)) * rate, rate }];
    });
  }

  function projectRange(result, start, end, direction, manualPoints) {
    const reversed = direction === 'oldToCurrent';
    const duration = reversed ? result?.oldDuration : result?.currentDuration;
    if (!validTime(start, duration) || !validTime(end, duration) || end < start) return null;
    const { routes, singles } = manualRanges(manualPoints, result);
    const exact = start === end ? project(singles, start, end, reversed) : [];
    const manual = exact.length ? exact : routes.flatMap(route => {
      const first = project(route, start, start, reversed)[0];
      const last = project(route, end, end, reversed)[0];
      return first && last ? [{ start: first.start, end: last.end, rate: first.rate }] : [];
    });
    const candidates = manual.length ? manual : project(result.regions || [], start, end, reversed);
    const best = candidates[0];
    if (!best || candidates.some(candidate => Math.abs(candidate.start - best.start) > timeTolerance ||
      Math.abs(candidate.end - best.end) > timeTolerance)) return null;
    return { ...best, source: manual.length ? 'manual' : 'content' };
  }

  function map(result, seconds, direction = 'currentToOld', manualPoints = []) {
    const match = projectRange(result, seconds, seconds, direction, manualPoints);
    return match && { time: match.start, rate: match.rate, source: match.source };
  }

  function mapRange(result, start, end, direction = 'currentToOld', manualPoints = []) {
    const match = projectRange(result, start, end, direction, manualPoints);
    return match && { start: match.start, end: match.end };
  }

  window.OfflineAlignment = Object.freeze({ analyze, map, mapRange });
})();
