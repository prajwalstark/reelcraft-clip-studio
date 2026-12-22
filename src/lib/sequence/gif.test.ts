import { describe, expect, it } from "vitest";
import {
  GifWriter,
  buildPalette,
  gifSize,
  gifTiming,
  indexPixels,
  lzw,
  paletteLookup,
} from "./gif";
import { type Sequence, addItem, fresh, patchItem } from "./model";

/** LZW decoding as a GIF reader does it (from the min-code-size byte through the sub-blocks). */
function unlzw(data: Uint8Array, at = 0): { indices: number[]; next: number } {
  const min = data[at++]!;
  const bytes: number[] = [];
  for (let n = data[at++]!; n; n = data[at++]!) for (let i = 0; i < n; i++) bytes.push(data[at++]!);
  const clear = 1 << min,
    eoi = clear + 1;
  let size = min + 1,
    table: number[][] = [],
    prev: number[] | null = null;
  const reset = () => {
    table = Array.from({ length: clear + 2 }, (_, i) => [i]);
    size = min + 1;
    prev = null;
  };
  reset();
  const out: number[] = [];
  let acc = 0,
    bits = 0,
    p = 0;
  for (;;) {
    while (bits < size) {
      acc |= (bytes[p++] ?? 0) << bits;
      bits += 8;
    }
    const code = acc & ((1 << size) - 1);
    acc >>>= size;
    bits -= size;
    if (code === clear) {
      reset();
      continue;
    }
    if (code === eoi) break;
    let entry: number[];
    if (code < table.length) entry = table[code]!;
    else if (prev && code === table.length) entry = [...prev, prev[0]!];
    else throw new Error(`bad code ${code}`);
    out.push(...entry);
    if (prev && table.length < 4096) table.push([...prev, entry[0]!]);
    if (table.length === 1 << size && size < 12) size++;
    prev = entry;
  }
  return { indices: out, next: at };
}

/** Decode a whole GIF89a into full frames of palette indices, compositing like a browser. */
function decode(file: Uint8Array) {
  const text = new TextDecoder().decode(file.subarray(0, 6));
  const u16 = (i: number) => file[i]! | (file[i + 1]! << 8);
  const width = u16(6),
    height = u16(8);
  const packed = file[10]!;
  let at = 13;
  const palette = file.subarray(at, at + 3 * (2 << (packed & 7)));
  at += palette.length;
  let loop = false;
  const frames: { indices: number[]; delay: number; rect: number[] }[] = [];
  let screen = new Array<number>(width * height).fill(0);
  let gce = { delay: 0, transparent: -1 };
  while (file[at] !== 0x3b) {
    if (file[at] === 0x21) {
      const label = file[at + 1]!;
      if (label === 0xf9) {
        gce = {
          delay: u16(at + 4),
          transparent: file[at + 3]! & 1 ? file[at + 6]! : -1,
        };
      } else if (label === 0xff) loop = true;
      at += 2;
      for (let n = file[at++]!; n; n = file[at++]!) at += n;
    } else if (file[at] === 0x2c) {
      const [x, y, w, h] = [u16(at + 1), u16(at + 3), u16(at + 5), u16(at + 7)];
      at += 10;
      const { indices, next } = unlzw(file, at);
      at = next;
      expect(indices.length).toBe(w * h);
      screen = [...screen];
      for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++) {
          const v = indices[j * w + i]!;
          if (v !== gce.transparent) screen[(y + j) * width + x + i] = v;
        }
      frames.push({ indices: screen, delay: gce.delay, rect: [x, y, w, h] });
    } else throw new Error(`unexpected byte ${file[at]} at ${at}`);
  }
  return { text, width, height, palette, loop, frames };
}

function seq(fps: 24 | 30 = 30, aspect: Sequence["aspect"] = "16:9"): Sequence {
  let s = fresh();
  s.fps = fps;
  s.aspect = aspect;
  s.assets = [
    {
      id: "a",
      name: "a.mp4",
      kind: "video",
      size: 1,
      lastModified: 1,
      duration: 10,
      origin: 0,
      width: 1920,
      height: 1080,
      hasAudio: false,
      peaks: [],
    },
  ];
  s = addItem(s, "a", "V1", 0);
  return patchItem(s, s.items[0]!.id, { frames: 90 });
}

describe("GIF timing and size", () => {
  it("samples the sequence at the GIF's rate with delays that add up", () => {
    const t = gifTiming(seq(), { range: "all", fps: 15 });
    expect(t.frames.slice(0, 4)).toEqual([0, 2, 4, 6]);
    expect(t.frames).toHaveLength(45);
    expect(t.delays.slice(0, 3)).toEqual([7, 6, 7]);
    expect(t.delays.reduce((a, b) => a + b)).toBe(300);
    // 24 fps at 10: frames 0, 2.4 → 2, 4.8 → 4, 7.2 → 7 …
    expect(gifTiming(seq(24), { range: "all", fps: 10 }).frames.slice(0, 4)).toEqual([0, 2, 4, 7]);
    // Never faster than the sequence.
    expect(gifTiming(seq(24), { range: "all", fps: 30 }).fps).toBe(24);
  });

  it("uses the In/Out marks (Out is inclusive)", () => {
    const s = { ...seq(), markIn: 30, markOut: 59 };
    const t = gifTiming(s, { range: "marks", fps: 15 });
    expect([t.start, t.stop, t.frames[0], t.frames.at(-1), t.frames.length]).toEqual([
      30, 60, 30, 58, 15,
    ]);
    expect(t.seconds).toBe(1);
  });

  it("keeps the aspect with the longer side at the chosen size", () => {
    expect(gifSize(seq(), 480)).toEqual({ width: 480, height: 270 });
    expect(gifSize(seq(30, "9:16"), 480)).toEqual({ width: 270, height: 480 });
    expect(gifSize(seq(30, "1:1"), 320)).toEqual({ width: 320, height: 320 });
  });
});

describe("GIF palette", () => {
  it("keeps the exact colours of a picture with few of them", () => {
    const px = new Uint8ClampedArray([255, 0, 0, 255, 0, 128, 255, 255, 255, 0, 0, 255]);
    const p = buildPalette([px]);
    const colours = Array.from({ length: p.length / 3 }, (_, i) => [
      ...p.subarray(i * 3, i * 3 + 3),
    ]);
    expect(colours).toHaveLength(2);
    expect(colours).toContainEqual([255, 0, 0]);
    expect(colours).toContainEqual([0, 128, 255]);
    const lut = paletteLookup(p);
    const idx = indexPixels(px, 3, 1, lut, false);
    expect([...idx].map((i) => colours[i])).toEqual([
      [255, 0, 0],
      [0, 128, 255],
      [255, 0, 0],
    ]);
  });

  it("covers a full gradient with at most 255 colours, closely", () => {
    const w = 256,
      h = 64;
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        px.set([x, (y * 4) & 255, 255 - x, 255], i);
      }
    const p = buildPalette([px]);
    expect(p.length / 3).toBeLessThanOrEqual(255);
    const lut = paletteLookup(p);
    const idx = indexPixels(px, w, h, lut, false);
    let err = 0;
    for (let i = 0; i < w * h; i++)
      for (let c = 0; c < 3; c++) err += Math.abs(px[i * 4 + c]! - p[idx[i]! * 3 + c]!);
    expect(err / (w * h * 3)).toBeLessThan(6);
  });

  it("dithers with a fixed pattern, so identical pictures give identical indices", () => {
    const px = new Uint8ClampedArray(16 * 16 * 4).map((_, i) =>
      i % 4 === 3 ? 255 : (i * 7) & 255,
    );
    const lut = paletteLookup(buildPalette([px], 16));
    expect(indexPixels(px, 16, 16, lut, true)).toEqual(indexPixels(px, 16, 16, lut, true));
    expect(indexPixels(px, 16, 16, lut, true)).not.toEqual(indexPixels(px, 16, 16, lut, false));
  });
});

describe("GIF encoding", () => {
  it("LZW round-trips runs, noise and data long enough to reset the table", () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) & 255;
    for (const data of [
      new Uint8Array(0),
      new Uint8Array([7]),
      new Uint8Array(10000).fill(3),
      Uint8Array.from({ length: 50000 }, rand),
      Uint8Array.from({ length: 30000 }, (_, i) => (i >> 4) & 15),
    ])
      expect(unlzw(lzw(data)).indices).toEqual([...data]);
  });

  it("writes frames that decode to what was added, cropped and transparent where unchanged", () => {
    const w = 8,
      h = 6;
    const palette = new Uint8Array([0, 0, 0, 255, 255, 255, 255, 0, 0]);
    const writer = new GifWriter(w, h, palette, true);
    const a = new Uint8Array(w * h).fill(0);
    const b = a.slice();
    b[2 * w + 3] = 1;
    b[3 * w + 5] = 2;
    writer.add(a, 7);
    writer.add(b, 6);
    writer.add(b.slice(), 7); // identical: lengthens the previous frame
    writer.add(a, 7);
    const gif = decode(writer.finish());
    expect([gif.text, gif.width, gif.height, gif.loop]).toEqual(["GIF89a", 8, 6, true]);
    expect([...gif.palette.subarray(3, 9)]).toEqual([255, 255, 255, 255, 0, 0]);
    expect(gif.frames.map((f) => f.delay)).toEqual([7, 13, 7]);
    expect(gif.frames.map((f) => f.indices)).toEqual([[...a], [...b], [...a]]);
    // The second frame only covers the changed rectangle.
    expect(gif.frames[1]!.rect).toEqual([3, 2, 3, 2]);
    expect(writer.frames).toBe(3);
  });

  it("can play once", () => {
    const writer = new GifWriter(2, 2, new Uint8Array(3), false);
    writer.add(new Uint8Array(4), 10);
    expect(decode(writer.finish()).loop).toBe(false);
  });
});
