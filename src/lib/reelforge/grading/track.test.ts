import { describe, expect, it } from "vitest";
import {
  applyTrack,
  maskBox,
  simplifyPath,
  startTracker,
  toGray,
  trackWidth,
  type Gray,
  type TrackPoint,
} from "./track";
import { DEFAULT_MASK, maskAt, withMaskKey, type GradeMask } from "./mask";

const W = 200;
const H = 120;
/** Smooth deterministic texture (a few sines), so patches are distinctive but not noisy. */
const texture = (x: number, y: number, seed: number) =>
  128 +
  40 * Math.sin(x * 0.31 + seed) * Math.cos(y * 0.23 - seed) +
  30 * Math.sin((x + 2 * y) * 0.17 + seed * 2) +
  20 * Math.cos((x - y) * 0.41 + seed * 3);

/** A frame with a textured 30×30 square "subject" centred at (sx, sy) over a still background. */
function frame(sx: number, sy: number, subject = true): Gray {
  const data = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const inside = subject && Math.abs(x - sx) < 15 && Math.abs(y - sy) < 15;
      // The subject's texture moves with it (sampled in its own coordinates, sub-pixel).
      data[y * W + x] = inside ? 60 + 0.8 * texture(x - sx, y - sy, 7) : texture(x, y, 1);
    }
  return { w: W, h: H, data };
}
/**
 * A frame whose subject (a textured 36×36 square) is centred at (sx, sy), `scale`× its size
 * and turned `deg` degrees clockwise; the background stays still.
 */
function posed(sx: number, sy: number, scale: number, deg: number): Gray {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const data = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      // Into the subject's own coordinates (undo the turn and the scale).
      const u = ((x - sx) * c + (y - sy) * s) / scale;
      const v = (-(x - sx) * s + (y - sy) * c) / scale;
      const inside = Math.abs(u) < 18 && Math.abs(v) < 18;
      data[y * W + x] = inside ? 60 + 0.8 * texture(u, v, 7) : texture(x, y, 1);
    }
  return { w: W, h: H, data };
}

/** The subject's path: right and down with a wobble, sub-pixel steps. */
const path = (i: number) => ({ x: 50 + i * 1.7, y: 40 + i * 0.9 + 4 * Math.sin(i / 6) });

const mask = (cx: number, cy: number): GradeMask => ({
  ...DEFAULT_MASK,
  x: cx / W,
  y: cy / H,
  w: 30 / W,
  h: 30 / H,
});

describe("mask tracking", () => {
  it("follows a moving subject without drifting (within ¾ pixel over 60 frames)", () => {
    const p0 = path(0);
    const tr = startTracker(mask(p0.x, p0.y), frame(p0.x, p0.y), 10);
    for (let i = 1; i <= 60; i++) {
      const p = path(i);
      expect(tr.push(frame(p.x, p.y), 10 + i / 30)).toBe(true);
    }
    expect(tr.lost).toBeNull();
    expect(tr.points).toHaveLength(61);
    let worst = 0;
    tr.points.forEach((pt, i) => {
      const p = path(i);
      worst = Math.max(worst, Math.abs(pt.x * W - p.x), Math.abs(pt.y * H - p.y));
    });
    // The test subject's edges snap to whole pixels, so ±½–¾ px is the floor; no growth.
    expect(worst).toBeLessThan(0.75);
    expect(tr.points[60]!.t).toBeCloseTo(10 + 60 / 30, 9);
  });

  it("follows size and angle too when asked", () => {
    // Over 60 frames: moves 45 px right, grows 30% and turns 24° clockwise.
    const pose = (i: number) => ({
      x: 70 + i * 0.75,
      y: 60 + 3 * Math.sin(i / 9),
      s: 1 + i * 0.005,
      r: i * 0.4,
    });
    const p0 = pose(0);
    const m = { ...DEFAULT_MASK, x: p0.x / W, y: p0.y / H, w: 46 / W, h: 46 / H, rotation: 5 };
    const tr = startTracker(m, posed(p0.x, p0.y, 1, 0), 0, { scale: true, rotate: true });
    for (let i = 1; i <= 60; i++) {
      const p = pose(i);
      expect(tr.push(posed(p.x, p.y, p.s, p.r), i / 30)).toBe(true);
    }
    let pos = 0;
    let size = 0;
    let turn = 0;
    tr.points.forEach((pt, i) => {
      const p = pose(i);
      pos = Math.max(pos, Math.abs(pt.x * W - p.x), Math.abs(pt.y * H - p.y));
      size = Math.max(size, Math.abs(pt.s! / p.s - 1));
      turn = Math.max(turn, Math.abs(pt.r! - p.r));
    });
    // The mask covers background too; the hard-edged test subject leaves ±½ px of noise.
    expect(pos).toBeLessThan(0.75);
    expect(size).toBeLessThan(0.025);
    expect(turn).toBeLessThan(0.75);
    // Written as keys: the mask grows and turns from where it was placed.
    const out = applyTrack(m, 0, tr.points);
    const end = maskAt(out, 2);
    expect(end.w / m.w).toBeCloseTo(1.3, 1);
    expect(end.rotation).toBeCloseTo(5 + 24, 0);
  });

  it("doesn't invent size or angle changes for a subject that only moves", () => {
    const p0 = path(0);
    const tr = startTracker(mask(p0.x, p0.y), frame(p0.x, p0.y), 0, { scale: true, rotate: true });
    for (let i = 1; i <= 60; i++) tr.push(frame(path(i).x, path(i).y), i / 30);
    expect(tr.lost).toBeNull();
    for (const pt of tr.points) {
      expect(Math.abs(pt.s! - 1)).toBeLessThan(0.01);
      expect(Math.abs(pt.r!)).toBeLessThan(0.5);
    }
    // Position-only tracking leaves size and angle out of the points.
    const plain = startTracker(mask(p0.x, p0.y), frame(p0.x, p0.y), 0);
    plain.push(frame(path(1).x, path(1).y), 1 / 30);
    expect(plain.points[1]).not.toHaveProperty("s", expect.any(Number));
  });

  it("tracks backward just the same (it only sees an order)", () => {
    const p = path(30);
    const tr = startTracker(mask(p.x, p.y), frame(p.x, p.y), 11);
    for (let i = 29; i >= 0; i--) tr.push(frame(path(i).x, path(i).y), 10 + i / 30);
    const end = tr.points.at(-1)!;
    expect(end.x * W).toBeCloseTo(path(0).x, 0);
    expect(end.y * H).toBeCloseTo(path(0).y, 0);
  });

  it("stops when the subject disappears, and refuses a featureless mask", () => {
    const p = path(0);
    const tr = startTracker(mask(p.x, p.y), frame(p.x, p.y), 0);
    expect(tr.push(frame(path(1).x, path(1).y), 0.1)).toBe(true);
    // A cut to a different shot (unrelated detail).
    let seed = 3;
    const other: Gray = {
      w: W,
      h: H,
      data: Float32Array.from(
        { length: W * H },
        () => (seed = (seed * 1103515245 + 12345) % 2147483648) % 256,
      ),
    };
    expect(tr.push(other, 0.2)).toBe(false);
    expect(tr.lost).toBe(0.2);
    expect(tr.push(frame(path(2).x, path(2).y), 0.3)).toBe(false);
    expect(tr.points).toHaveLength(2);
    const flat: Gray = { w: W, h: H, data: new Float32Array(W * H).fill(90) };
    expect(() => startTracker(mask(100, 60), flat, 0)).toThrow(/enough detail/);
  });

  it("converts RGBA to luma and sizes the tracking frame from the mask", () => {
    const g = toGray(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]), 2, 1);
    expect(g.data[0]).toBeCloseTo(0.2126 * 255, 3);
    expect(g.data[1]).toBeCloseTo(0.7152 * 255, 3);
    // A 10%-wide mask wants a 560 px frame (capped at 400); a big mask needs a smaller one.
    expect(trackWidth({ ...DEFAULT_MASK, w: 0.1 }, 1920, 1080)).toBe(400);
    expect(trackWidth({ ...DEFAULT_MASK, w: 0.4 }, 1920, 1080)).toBe(140);
    // Following size or angle needs more detail: twice the resolution.
    expect(trackWidth({ ...DEFAULT_MASK, w: 0.4 }, 1920, 1080, true)).toBe(280);
    expect(trackWidth({ ...DEFAULT_MASK, w: 0.1 }, 1920, 1080, true)).toBe(640);
    // A rotated mask's box grows to cover it.
    const b = maskBox({ ...DEFAULT_MASK, w: 0.2, h: 0.2, rotation: 45 }, 100, 100);
    expect(b.w).toBeCloseTo(20 * Math.SQRT2, 6);
  });

  it("simplifies a path to the points that matter", () => {
    const line: TrackPoint[] = Array.from({ length: 50 }, (_, i) => ({ t: i, x: i / 100, y: 0.5 }));
    expect(simplifyPath(line, 0.001)).toHaveLength(2);
    const corner = line.map((p) => ({ ...p, y: p.t < 25 ? 0.5 : 0.5 + (p.t - 25) / 100 }));
    const s = simplifyPath(corner, 0.001);
    expect(s.map((p) => p.t)).toEqual([0, 25, 49]);
  });

  it("writes the path as keys, keeping keys outside it and the mask's size", () => {
    const m = withMaskKey(
      withMaskKey({ ...DEFAULT_MASK, w: 0.3, rotation: 10 }, 1, { x: 0.1 }),
      9,
      { x: 0.9 },
    );
    const pts: TrackPoint[] = Array.from({ length: 61 }, (_, i) => ({
      t: 3 + i / 30,
      x: 0.4 + 0.1 * Math.sin(i / 10),
      y: 0.5,
    }));
    const out = applyTrack(m, 3, pts);
    const ts = out.keys!.map((k) => k.t);
    expect(ts[0]).toBe(1);
    expect(ts.at(-1)).toBe(9);
    expect(ts).toContain(3);
    expect(ts).toContain(5);
    expect(out.keys!.length).toBeLessThan(40); // simplified
    for (let i = 0; i <= 60; i++) {
      const t = 3 + i / 30;
      expect(Math.abs(maskAt(out, t).x - (0.4 + 0.1 * Math.sin(i / 10)))).toBeLessThan(0.003);
    }
    expect(maskAt(out, 4)).toMatchObject({ w: 0.3, rotation: 10 });
    // A track that would need too many keys is simplified harder to fit the limit.
    const wiggly: TrackPoint[] = Array.from({ length: 1000 }, (_, i) => ({
      t: i / 30,
      x: 0.5 + 0.2 * Math.sin(i),
      y: 0.5,
    }));
    expect(applyTrack(DEFAULT_MASK, 0, wiggly).keys!.length).toBeLessThanOrEqual(200);
  });
});
