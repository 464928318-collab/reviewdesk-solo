(() => {
  "use strict";

  const maximumIndexBytes = 64 * 1024 * 1024;
  const maximumFrames = 2_000_000;
  const invalid = "Unsupported or invalid video frame index";

  function boxType(view, offset) {
    return String.fromCharCode(
      view.getUint8(offset), view.getUint8(offset + 1),
      view.getUint8(offset + 2), view.getUint8(offset + 3),
    );
  }

  function boxHeader(view, offset, available) {
    const type = boxType(view, offset + 4);
    let bytes = view.getUint32(offset);
    const header = bytes === 1 ? 16 : 8;
    if (bytes === 1) bytes = Number(view.getBigUint64(offset + 8));
    if (bytes === 0) bytes = available;
    if (!Number.isSafeInteger(bytes) || bytes < header || bytes > available) {
      throw new Error(invalid);
    }
    return { type, header, bytes };
  }

  function* boxes(view, { start, end }) {
    for (let offset = start; offset + 8 <= end;) {
      const { type, header, bytes } = boxHeader(view, offset, end - offset);
      yield { type, start: offset + header, end: offset + bytes };
      offset += bytes;
    }
  }

  function movieTimes(view, movie) {
    const child = (parent, type) => {
      if (!parent) return;
      for (const box of boxes(view, parent)) {
        if (box.type === type) return box;
      }
    };
    const u32 = offset => view.getUint32(offset);
    const scale = box => box && u32(box.start + (view.getUint8(box.start) === 1 ? 20 : 12));
    const movieScale = scale(child(movie, "mvhd"));
    for (const track of boxes(view, movie)) {
      if (track.type !== "trak") continue;
      const media = child(track, "mdia");
      const handler = child(media, "hdlr");
      if (!handler || boxType(view, handler.start + 8) !== "vide") continue;

      const table = child(child(media, "minf"), "stbl");
      const decoding = child(table, "stts");
      const sizes = child(table, "stsz") || child(table, "stz2");
      const frameCount = sizes && u32(sizes.start + 8);
      const mediaScale = scale(child(media, "mdhd"));
      if (!decoding || !mediaScale || !frameCount || frameCount > maximumFrames) continue;

      const samples = new Float64Array(frameCount);
      let index = 0;
      let elapsed = 0;
      for (let offset = decoding.start + 8; offset + 8 <= decoding.end; offset += 8) {
        const length = u32(offset);
        const delta = u32(offset + 4);
        if (index + length > frameCount) throw new Error(invalid);
        for (let n = 0; n < length; n++) {
          samples[index++] = elapsed;
          elapsed += delta;
        }
      }
      if (index !== frameCount || elapsed <= 0) throw new Error(invalid);

      const presentation = child(table, "ctts");
      if (presentation) {
        const signed = view.getUint8(presentation.start) === 1;
        index = 0;
        for (let offset = presentation.start + 8; offset + 8 <= presentation.end; offset += 8) {
          const length = u32(offset);
          const shift = signed ? view.getInt32(offset + 4) : u32(offset + 4);
          if (index + length > frameCount) throw new Error(invalid);
          for (let n = 0; n < length; n++) samples[index++] += shift;
        }
        if (index !== frameCount) throw new Error(invalid);
      }
      samples.sort();

      const edits = child(child(track, "edts"), "elst");
      const visible = [];
      if (edits) {
        if (!movieScale) throw new Error(invalid);
        const wide = view.getUint8(edits.start) === 1;
        const stride = wide ? 20 : 12;
        let editTime = 0;
        for (let offset = edits.start + 8; offset + stride <= edits.end; offset += stride) {
          const editDuration = (wide ? Number(view.getBigUint64(offset)) : u32(offset)) / movieScale;
          const start = wide ? Number(view.getBigInt64(offset + 8)) : view.getInt32(offset + 4);
          const rate = view.getInt32(offset + (wide ? 16 : 8));
          if (rate !== 65536) throw new Error(invalid);
          if (start >= 0 && editDuration > 0) {
            const end = start + editDuration * mediaScale;
            let first = 0;
            let last = samples.length;
            while (first < last) {
              const middle = Math.floor((first + last) / 2);
              if (samples[middle] < start) first = middle + 1;
              else last = middle;
            }
            if (first > 0 && (first === samples.length || samples[first] > start)) visible.push(editTime);
            for (let n = first; n < samples.length && samples[n] < end - 0.001; n++) {
              visible.push(editTime + (samples[n] - start) / mediaScale);
              if (visible.length > maximumFrames) throw new Error(invalid);
            }
          }
          editTime += editDuration;
        }
      } else {
        for (const sample of samples) visible.push(Math.max(0, sample / mediaScale));
      }
      const times = visible.filter((time, n) => n === 0 || time > visible[n - 1] + 1e-8);
      const fps = frameCount * mediaScale / elapsed;
      if (times.length && Number.isFinite(fps) && fps > 0) return { times, fps };
    }
    return null;
  }

  async function inspect(file) {
    try {
      const total = file.size;
      const initial = new DataView(await file.slice(0, Math.min(512 * 1024, total)).arrayBuffer());
      let offset = 0;
      for (let attempts = 0; attempts < 128 && offset + 8 <= total; attempts++) {
        const cached = offset + Math.min(16, total - offset) <= initial.byteLength;
        const view = cached
          ? initial
          : new DataView(await file.slice(offset, offset + 16).arrayBuffer());
        const { type, header, bytes } = boxHeader(view, cached ? offset : 0, total - offset);
        if (type === "moov") {
          if (bytes > maximumIndexBytes) return null;
          if (offset + bytes <= initial.byteLength) {
            return movieTimes(initial, { start: offset + header, end: offset + bytes });
          }
          const movie = new DataView(await file.slice(offset, offset + bytes).arrayBuffer());
          return movieTimes(movie, { start: header, end: bytes });
        }
        offset += bytes;
      }
    } catch {
      // The browser can still play many videos whose frame index cannot be read here.
    }
    return null;
  }

  async function detect(file) {
    const metadata = await inspect(file);
    return metadata?.fps ?? null;
  }

  function frameAt(times, seconds) {
    let first = 0;
    let last = times.length;
    while (first < last) {
      const middle = Math.floor((first + last) / 2);
      if (times[middle] <= seconds + 0.00001) first = middle + 1;
      else last = middle;
    }
    return Math.max(0, first - 1);
  }

  window.OfflineFrames = Object.freeze({ inspect, detect, frameAt });
})();
