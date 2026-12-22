// Animated GIF export: timing, palette, dithering and the file itself (GIF89a). The frames come
// from the same renderer as video exports (see exportGif in media.ts); everything here is pure.
//
// A GIF has at most 256 colours. One palette is built for the whole animation from frames
// sampled across it (median cut), so colours don't shift between frames. Ordered (Bayer)
// dithering smooths gradients and, unlike error diffusion, gives the same pattern on every
// frame, so still areas stay still. Each frame then stores only what changed since the previous
// one: unchanged pixels are transparent and the frame is cropped to the changed area, which keeps
// files small. Index 255 is reserved for that transparency.
import { type Sequence, dimensions, totalFrames } from "./model";

export const GIF_SIZES = [320, 480, 640, 800] as const;
export type GifSize = (typeof GIF_SIZES)[number];
export const GIF_RATES = [10, 12, 15, 24, 30] as const;
export type GifRate = (typeof GIF_RATES)[number];
/** Longest GIF, in frames: about a minute at 15 fps. */
export const MAX_GIF_FRAMES = 900;

export interface GifOptions {
  /** The whole sequence, or the timeline In/Out marks. */
  range: "all" | "marks";
  /** Length of the longer side, in pixels. */
  size: GifSize;
  /** Frames per second (at most the sequence's). */
  fps: GifRate;
  dither: boolean;
  /** Loop forever, or play once. */
  loop: boolean;
}
export const DEFAULT_GIF: GifOptions = {
  range: "all",
  size: 480,
  fps: 15,
  dither: true,
  loop: true,
};

/** Output size: the sequence's aspect with the longer side `size` (even numbers). */
export function gifSize(s: Sequence, size: GifSize) {
  const d = dimensions(s, 1080);
  const k = size / Math.max(d.width, d.height);
  const even = (v: number) => Math.max(2, Math.round((v * k) / 2) * 2);
  return { width: even(d.width), height: even(d.height) };
}

/** Whether the timeline has a usable In/Out range. */
export function hasMarks(s: Sequence) {
  return s.markIn !== undefined || s.markOut !== undefined;
}

/**
 * Which sequence frames the GIF shows and for how long (centiseconds, GIF's unit). Frame k is
 * the sequence frame at k / fps; delays are rounded so the total stays in time.
 */
export function gifTiming(s: Sequence, opts: Pick<GifOptions, "range" | "fps">) {
  const total = totalFrames(s);
  let start = 0,
    stop = total;
  if (opts.range === "marks") {
    start = Math.max(0, Math.min(total, s.markIn ?? 0));
    stop = Math.min(total, s.markOut !== undefined ? s.markOut + 1 : total);
  }
  const fps = Math.min(opts.fps, s.fps);
  const frames: number[] = [];
  const delays: number[] = [];
  for (let k = 0; ; k++) {
    const f = start + Math.floor((k * s.fps) / fps + 1e-9);
    if (f >= stop) break;
    frames.push(f);
    delays.push(Math.round(((k + 1) * 100) / fps) - Math.round((k * 100) / fps));
  }
  return { start, stop, fps, frames, delays, seconds: (stop - start) / s.fps };
}

/** RGB as a 15-bit key (5 bits a channel). */
const key15 = (r: number, g: number, b: number) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

/**
 * A palette of at most `max` colours for these RGBA pictures, by median cut over a 15-bit
 * histogram: the box with the widest spread (weighted by pixel count) is split at its median
 * until there are enough; each colour is the average of the pixels in its box.
 */
export function buildPalette(pictures: readonly Uint8ClampedArray[], max = 255): Uint8Array {
  const count = new Float64Array(32768),
    sum = new Float64Array(32768 * 3);
  for (const px of pictures)
    for (let i = 0; i < px.length; i += 4) {
      const k = key15(px[i]!, px[i + 1]!, px[i + 2]!);
      count[k] = count[k]! + 1;
      sum[k * 3] = sum[k * 3]! + px[i]!;
      sum[k * 3 + 1] = sum[k * 3 + 1]! + px[i + 1]!;
      sum[k * 3 + 2] = sum[k * 3 + 2]! + px[i + 2]!;
    }
  const used: number[] = [];
  for (let k = 0; k < 32768; k++) if (count[k]) used.push(k);
  const channel = (k: number, c: number) => (k >> (10 - c * 5)) & 31;
  type Box = { keys: number[]; spread: number; axis: number };
  const measure = (keys: number[]): Box => {
    let best = 0,
      axis = 0;
    for (let c = 0; c < 3; c++) {
      let lo = 31,
        hi = 0;
      for (const k of keys) {
        const v = channel(k, c);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      // Green matters most to the eye, blue least.
      const spread = (hi - lo) * [1, 1.2, 0.8][c]!;
      if (spread > best) [best, axis] = [spread, c];
    }
    let n = 0;
    for (const k of keys) n += count[k]!;
    return { keys, spread: best * Math.sqrt(n), axis };
  };
  const boxes: Box[] = used.length ? [measure(used)] : [];
  while (boxes.length < max) {
    let i = -1;
    for (let j = 0; j < boxes.length; j++)
      if (boxes[j]!.keys.length > 1 && (i < 0 || boxes[j]!.spread > boxes[i]!.spread)) i = j;
    if (i < 0) break;
    const { keys, axis } = boxes[i]!;
    keys.sort((a, b) => channel(a, axis) - channel(b, axis));
    let half = 0,
      n = 0;
    for (const k of keys) half += count[k]!;
    half /= 2;
    let cut = 1;
    for (; cut < keys.length - 1; cut++) {
      n += count[keys[cut - 1]!]!;
      if (n >= half) break;
    }
    boxes.splice(i, 1, measure(keys.slice(0, cut)), measure(keys.slice(cut)));
  }
  const palette = new Uint8Array(Math.max(1, boxes.length) * 3);
  boxes.forEach((box, i) => {
    let n = 0,
      r = 0,
      g = 0,
      b = 0;
    for (const k of box.keys) {
      n += count[k]!;
      r += sum[k * 3]!;
      g += sum[k * 3 + 1]!;
      b += sum[k * 3 + 2]!;
    }
    palette[i * 3] = Math.round(r / n);
    palette[i * 3 + 1] = Math.round(g / n);
    palette[i * 3 + 2] = Math.round(b / n);
  });
  return palette;
}

/** For every 15-bit colour, the nearest palette entry (by weighted RGB distance). */
export function paletteLookup(palette: Uint8Array): Uint8Array {
  const n = palette.length / 3;
  const lut = new Uint8Array(32768);
  for (let k = 0; k < 32768; k++) {
    const r = ((k >> 10) << 3) | 4,
      g = (((k >> 5) & 31) << 3) | 4,
      b = ((k & 31) << 3) | 4;
    let best = 0,
      bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const dr = r - palette[i * 3]!,
        dg = g - palette[i * 3 + 1]!,
        db = b - palette[i * 3 + 2]!;
      const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (d < bestD) [best, bestD] = [i, d];
    }
    lut[k] = best;
  }
  return lut;
}

// 8×8 Bayer matrix, as offsets of −0.5…0.5.
const BAYER = (() => {
  const m = [0, 2, 3, 1];
  const out = new Float32Array(64);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      let v = 0;
      for (let bit = 0; bit < 3; bit++)
        v = v * 4 + m[(((y >> (2 - bit)) & 1) << 1) | ((x >> (2 - bit)) & 1)]!;
      out[y * 8 + x] = (v + 0.5) / 64 - 0.5;
    }
  return out;
})();

/** Palette indices for an RGBA picture, optionally with ordered dithering. */
export function indexPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  lut: Uint8Array,
  dither: boolean,
): Uint8Array {
  const out = new Uint8Array(width * height);
  // About one step of a 6-levels-a-channel palette, scaled down: enough to break up bands.
  const amount = dither ? 24 : 0;
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const o = amount * BAYER[(y & 7) * 8 + (x & 7)]!;
      const r = Math.min(255, Math.max(0, rgba[i * 4]! + o)),
        g = Math.min(255, Math.max(0, rgba[i * 4 + 1]! + o)),
        b = Math.min(255, Math.max(0, rgba[i * 4 + 2]! + o));
      out[i] = lut[key15(r, g, b)]!;
    }
  return out;
}

/** GIF's LZW compression of 8-bit indices, packed into ≤255-byte sub-blocks. */
export function lzw(indices: Uint8Array, minCodeSize = 8): Uint8Array {
  const clear = 1 << minCodeSize,
    eoi = clear + 1;
  const out: number[] = [];
  let bits = 0,
    acc = 0;
  const emit = (code: number, size: number) => {
    acc |= code << bits;
    bits += size;
    while (bits >= 8) {
      out.push(acc & 255);
      acc >>>= 8;
      bits -= 8;
    }
  };
  // Dictionary: (prefix code << 8 | byte) → code, in an open-addressed table.
  const HASH = 1 << 14;
  const keys = new Int32Array(HASH),
    codes = new Int16Array(HASH);
  let next = eoi + 1,
    size = minCodeSize + 1;
  const reset = () => {
    keys.fill(-1);
    next = eoi + 1;
    size = minCodeSize + 1;
  };
  reset();
  emit(clear, size);
  if (indices.length) {
    let prefix = indices[0]!;
    for (let i = 1; i < indices.length; i++) {
      const byte = indices[i]!;
      const k = (prefix << 8) | byte;
      let h = (k * 2654435761) >>> 18;
      while (keys[h] !== -1 && keys[h] !== k) h = (h + 1) & (HASH - 1);
      if (keys[h] === k) {
        prefix = codes[h]!;
        continue;
      }
      emit(prefix, size);
      if (next < 4096) {
        keys[h] = k;
        codes[h] = next;
        // The decoder widens its codes once its table reaches the next power of two.
        if (next === 1 << size && size < 12) size++;
        next++;
      } else {
        emit(clear, size);
        reset();
      }
      prefix = byte;
    }
    emit(prefix, size);
  }
  emit(eoi, size);
  if (bits) out.push(acc & 255);
  // Sub-blocks: a length byte, then up to 255 bytes; a zero-length block ends the data.
  const blocks = new Uint8Array(1 + out.length + Math.ceil(out.length / 255) + 1);
  let p = 0;
  blocks[p++] = minCodeSize;
  for (let i = 0; i < out.length; i += 255) {
    const n = Math.min(255, out.length - i);
    blocks[p++] = n;
    for (let j = 0; j < n; j++) blocks[p++] = out[i + j]!;
  }
  blocks[p++] = 0;
  return blocks.subarray(0, p);
}

const TRANSPARENT = 255;

/**
 * Writes a GIF89a frame by frame. Frames that are identical to the one before only lengthen
 * its delay; others store just the rectangle that changed, with unchanged pixels transparent.
 */
export class GifWriter {
  private parts: Uint8Array[] = [];
  private shown: Uint8Array | null = null;
  private pending: { indices: Uint8Array; delay: number } | null = null;
  frames = 0;
  constructor(
    readonly width: number,
    readonly height: number,
    palette: Uint8Array,
    loop: boolean,
  ) {
    const head: number[] = [...new TextEncoder().encode("GIF89a")];
    const u16 = (v: number) => head.push(v & 255, (v >> 8) & 255);
    u16(width);
    u16(height);
    // Global colour table of 256 entries (index 255 stays free for transparency).
    head.push(0xf7, 0, 0);
    for (let i = 0; i < 256; i++)
      head.push(palette[i * 3] ?? 0, palette[i * 3 + 1] ?? 0, palette[i * 3 + 2] ?? 0);
    if (loop) head.push(0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0);
    this.parts.push(new Uint8Array(head));
  }
  /** Add a frame of palette indices (width × height) shown for `delay` centiseconds. */
  add(indices: Uint8Array, delay: number) {
    if (this.pending && equal(this.pending.indices, indices)) {
      this.pending.delay += delay;
      return;
    }
    this.flush();
    this.pending = { indices, delay };
  }
  private flush() {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const { width: w, height: h } = this;
    const prev = this.shown;
    // The area that changed since the frame on screen (all of it for the first frame).
    let x0 = 0,
      y0 = 0,
      x1 = w - 1,
      y1 = h - 1;
    if (prev) {
      x0 = w;
      y0 = h;
      x1 = -1;
      y1 = -1;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          if (p.indices[y * w + x] !== prev[y * w + x]) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
      // add() merges identical frames, so something changed.
    }
    const cw = x1 - x0 + 1,
      ch = y1 - y0 + 1;
    const crop = new Uint8Array(cw * ch);
    for (let y = 0; y < ch; y++)
      for (let x = 0; x < cw; x++) {
        const i = (y + y0) * w + x + x0;
        const v = p.indices[i]!;
        crop[y * cw + x] = prev && prev[i] === v ? TRANSPARENT : v;
      }
    const delay = Math.min(65535, Math.max(2, p.delay));
    const head = [
      // Graphic control: leave the frame in place, transparent index 255 (after the first).
      0x21,
      0xf9,
      4,
      (1 << 2) | (prev ? 1 : 0),
      delay & 255,
      delay >> 8,
      TRANSPARENT,
      0,
      // Image descriptor, no local colour table.
      0x2c,
      x0 & 255,
      x0 >> 8,
      y0 & 255,
      y0 >> 8,
      cw & 255,
      cw >> 8,
      ch & 255,
      ch >> 8,
      0,
    ];
    this.parts.push(new Uint8Array(head), lzw(crop));
    this.shown = p.indices;
    this.frames++;
  }
  /** The finished file's bytes. */
  finish(): Uint8Array<ArrayBuffer> {
    this.flush();
    this.parts.push(new Uint8Array([0x3b]));
    const out = new Uint8Array(this.parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    this.parts = [];
    return out;
  }
}

function equal(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
