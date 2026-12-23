import { describe, expect, it } from "vitest";
import { DEFAULT_FRAMING, computeLayout, type Framing } from "./core";
import {
  buildPath,
  centreFor,
  cropWindow,
  histogram,
  histogramDistance,
  interestPoint,
  keyAt,
  panFor,
  pathAt,
  pickTarget,
  readReframe,
  reframedFraming,
  removeKeyAt,
  setKeyAt,
  type Detection,
  type ReframeSample,
} from "./reframe";

const vertical: Framing = { ...DEFAULT_FRAMING, aspect: "9:16" };
// A 16:9 source in a 9:16 crop shows 31.6% of the width and the full height.
const win = cropWindow(1920, 1080, 1080, 1920, vertical);

function frame(w: number, h: number, paint: (x: number, y: number) => [number, number, number]) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y);
      px.set([r, g, b, 255], (y * w + x) * 4);
    }
  return px;
}
const face = (x: number, y = 0.4, size = 0.1, score = 0.9): Detection => ({
  kind: "face",
  x,
  y,
  w: size,
  h: size * 1.6,
  score,
});
const sample = (t: number, detections: Detection[] = [], interest = null): ReframeSample => ({
  t,
  detections,
  interest,
});

describe("crop window and pan", () => {
  it("measures the crop as a share of the source", () => {
    expect(win.w).toBeCloseTo(0.3164, 3);
    expect(win.h).toBe(1);
    const zoomed = cropWindow(1920, 1080, 1080, 1920, { ...vertical, zoom: 2 });
    expect(zoomed.w).toBeCloseTo(0.1582, 3);
    expect(zoomed.h).toBeCloseTo(0.5, 5);
  });
  it("turns a centre into the pan that puts it in the middle of the output", () => {
    for (const cx of [0.2, 0.5, 0.8]) {
      const fx = panFor(cx, win.w);
      const l = computeLayout(1920, 1080, 1080, 1920, { ...vertical, fx });
      // The source point cx lands at the output's horizontal centre.
      expect(l.dx + cx * l.dw).toBeCloseTo(540, 3);
      expect(centreFor(fx, win.w)).toBeCloseTo(cx, 6);
    }
    // Past the edge it stops at the edge, and without room to pan it stays centred.
    expect(panFor(0.01, win.w)).toBe(0);
    expect(panFor(0.99, win.w)).toBe(1);
    expect(panFor(0.2, 1)).toBe(0.5);
  });
});

describe("path keys", () => {
  const keys = [
    { t: 1, x: 0.2, y: 0.5 },
    { t: 3, x: 0.6, y: 0.5 },
  ];
  it("interpolates between keys and holds outside them", () => {
    expect(pathAt(keys, 0)).toEqual({ x: 0.2, y: 0.5 });
    expect(pathAt(keys, 2)!.x).toBeCloseTo(0.4, 6);
    expect(pathAt(keys, 9)).toEqual({ x: 0.6, y: 0.5 });
    expect(pathAt([], 1)).toBeNull();
  });
  it("frames each moment on the path, keeping zoom and aspect", () => {
    const f = reframedFraming({ reframe: { keys } }, vertical, 2, 1920, 1080, 1080, 1920);
    expect(centreFor(f.fx, win.w)).toBeCloseTo(0.4, 6);
    expect(f.zoom).toBe(1);
    // A square crop of the same source still centres on the same point.
    const sq = reframedFraming(
      { reframe: { keys } },
      { ...vertical, aspect: "1:1" },
      2,
      1920,
      1080,
      1080,
      1080,
    );
    const sqWin = cropWindow(1920, 1080, 1080, 1080, { ...vertical, aspect: "1:1" });
    expect(centreFor(sq.fx, sqWin.w)).toBeCloseTo(0.4, 6);
    // Fit (bars) has nothing to crop, so the path is ignored.
    const fit = { ...vertical, fit: "fit" as const };
    expect(reframedFraming({ reframe: { keys } }, fit, 2, 1920, 1080, 1080, 1920)).toBe(fit);
  });
  it("adds, replaces and removes keys at the playhead", () => {
    let k = setKeyAt(keys, 2, 0.5, 0.5);
    expect(k.map((x) => x.t)).toEqual([1, 2, 3]);
    k = setKeyAt(k, 2.01, 0.7, 0.4);
    expect(k).toHaveLength(3);
    expect(keyAt(k, 2)).toEqual({ t: 2.01, x: 0.7, y: 0.4 });
    expect(removeKeyAt(k, 2).map((x) => x.t)).toEqual([1, 3]);
  });
});

describe("choosing the subject", () => {
  it("takes in two faces that fit the crop together", () => {
    const t = pickTarget(sample(0, [face(0.4), face(0.55)]), null, win)!;
    expect(t.kind).toBe("face");
    expect(t.x).toBeCloseTo(0.475, 5);
    // Faces sit a little above the middle of the crop.
    expect(t.y).toBeCloseTo(0.5, 5);
  });
  it("follows the biggest of faces too far apart, then sticks with it", () => {
    const apart = [face(0.15, 0.4, 0.12), face(0.85, 0.4, 0.1)];
    expect(pickTarget(sample(0, apart), null, win)!.x).toBeCloseTo(0.15, 5);
    // Having followed the right-hand face, a similar left one doesn't steal the camera.
    const similar = [face(0.15, 0.4, 0.105), face(0.85, 0.4, 0.1)];
    expect(pickTarget(sample(0, similar), { x: 0.85, y: 0.5 }, win)!.x).toBeCloseTo(0.85, 5);
  });
  it("prefers faces, then people, then objects, then visual interest", () => {
    const person: Detection = { kind: "person", x: 0.7, y: 0.5, w: 0.2, h: 0.8, score: 0.8 };
    const cup: Detection = { kind: "object", x: 0.3, y: 0.6, w: 0.05, h: 0.05, score: 0.9 };
    expect(pickTarget(sample(0, [cup, person, face(0.2)]), null, win)!.kind).toBe("face");
    expect(pickTarget(sample(0, [cup, person]), null, win)!.x).toBe(0.7);
    expect(pickTarget(sample(0, [cup]), null, win)!.kind).toBe("object");
    const s: ReframeSample = { t: 0, detections: [], interest: { x: 0.3, y: 0.4 } };
    expect(pickTarget(s, null, win)).toEqual({ x: 0.3, y: 0.4, kind: "interest" });
    expect(pickTarget(sample(0), null, win)).toBeNull();
  });
  it("ignores small faces far behind the main one", () => {
    const t = pickTarget(sample(0, [face(0.3, 0.4, 0.15), face(0.9, 0.3, 0.03)]), null, win)!;
    expect(t.x).toBeCloseTo(0.3, 5);
  });
});

describe("visual interest", () => {
  it("finds a bright object on a plain background", () => {
    const px = frame(96, 54, (x, y) =>
      Math.abs(x - 70) < 6 && Math.abs(y - 20) < 6 ? [250, 60, 40] : [30, 30, 35],
    );
    const p = interestPoint(px, 96, 54)!;
    expect(p.x).toBeCloseTo(70.5 / 96, 1);
    expect(p.y).toBeCloseTo(20.5 / 54, 1);
  });
  it("follows what moves when the background is busy", () => {
    const stripes = (x: number) => (x % 8 < 4 ? 200 : 40);
    const at = (cx: number) =>
      frame(96, 54, (x, y) =>
        Math.hypot(x - cx, y - 27) < 5
          ? [stripes(x + 2), 90, 90]
          : [stripes(x), stripes(x), stripes(x)],
      );
    const p = interestPoint(at(22), 96, 54, at(18))!;
    expect(p.x).toBeLessThan(0.4);
  });
  it("has nothing to say about a flat frame", () => {
    expect(
      interestPoint(
        frame(32, 18, () => [90, 90, 90]),
        32,
        18,
      ),
    ).toBeNull();
  });
});

describe("scene cuts", () => {
  it("measures histogram change", () => {
    const dark = histogram(frame(32, 18, () => [20, 20, 20]));
    const darkish = histogram(frame(32, 18, (x) => [20 + (x % 3), 20, 22]));
    const bright = histogram(frame(32, 18, () => [230, 200, 40]));
    expect(histogramDistance(dark, dark)).toBe(0);
    expect(histogramDistance(dark, darkish)).toBeLessThan(0.35);
    expect(histogramDistance(dark, bright)).toBeCloseTo(1, 5);
  });
});

describe("camera path", () => {
  const times = (n: number, rate = 5) => Array.from({ length: n }, (_, i) => i / rate);
  it("holds still for a subject that stays put, jitter and all", () => {
    const samples = times(50).map((t, i) => sample(t, [face(0.6 + (i % 2 ? 0.01 : -0.01))]));
    const { keys, coverage } = buildPath(samples, [], win);
    expect(keys).toHaveLength(2);
    expect(keys.every((k) => Math.abs(k.x - keys[0]!.x) < 1e-6)).toBe(true);
    expect(coverage.face).toBe(1);
  });
  it("pans smoothly to a subject that moves, within the picture", () => {
    // Walks from 0.3 to 0.9 over 2 s, starting at 2 s.
    const samples = times(50).map((t) =>
      sample(t, [face(0.3 + 0.6 * Math.min(1, Math.max(0, (t - 2) / 2)))]),
    );
    const { keys } = buildPath(samples, [], win);
    const xs = times(100, 10).map((t) => pathAt(keys, t)!.x);
    expect(xs[0]).toBeCloseTo(0.3, 2);
    // Stops at the picture's edge (half the crop in from the right), not at 0.9.
    // (Keys are stored to 4 decimals.)
    expect(Math.max(...xs)).toBeLessThanOrEqual(1 - win.w / 2 + 1e-4);
    expect(xs.at(-1)).toBeCloseTo(1 - win.w / 2, 2);
    // No jumps: at most a few % of the width between tenths of a second.
    const steps = xs.slice(1).map((x, i) => Math.abs(x - xs[i]!));
    expect(Math.max(...steps)).toBeLessThan(0.05);
    expect(keys.length).toBeLessThan(25);
  });
  it("cuts with the picture at a scene cut", () => {
    const samples = times(30).map((t) => sample(t, [face(t < 3 ? 0.25 : 0.75)]));
    const { keys } = buildPath(samples, [3], win);
    expect(pathAt(keys, 2.98)!.x).toBeCloseTo(0.25, 2);
    expect(pathAt(keys, 3)!.x).toBeCloseTo(0.75, 2);
  });
  it("fills gaps with the nearest subject and reports coverage", () => {
    const samples = times(10).map((t, i) => sample(t, i < 5 ? [face(0.4)] : []));
    const { keys, coverage } = buildPath(samples, [], win);
    expect(pathAt(keys, 1.8)!.x).toBeCloseTo(0.4, 3);
    expect(coverage).toMatchObject({ face: 0.5, none: 0.5 });
  });
  it("responds to smaller moves in responsive mode", () => {
    // A move of 0.05 of the width: inside the calm camera's dead zone, outside the responsive one's.
    const samples = times(30).map((t) => sample(t, [face(t < 3 ? 0.4 : 0.45)]));
    const calm = buildPath(samples, [], win, "calm").keys;
    const quick = buildPath(samples, [], win, "responsive").keys;
    expect(pathAt(calm, 5)!.x).toBeCloseTo(0.4, 3);
    expect(pathAt(quick, 5)!.x).toBeCloseTo(0.45, 2);
  });
});

describe("saved paths", () => {
  it("keeps valid keys in order and drops the rest", () => {
    const r = readReframe(
      {
        keys: [
          { t: 2, x: 0.5, y: 0.5 },
          { t: 1, x: 1.4, y: -1 },
          { t: 99, x: 0.5, y: 0.5 },
          { t: "x", x: 0, y: 0 },
          null,
        ],
        follow: "subject",
        camera: "wild",
      },
      10,
    );
    expect(r).toEqual({
      keys: [
        { t: 1, x: 1, y: 0 },
        { t: 2, x: 0.5, y: 0.5 },
      ],
      follow: "subject",
    });
    expect(readReframe({ keys: [] }, 10)).toBeUndefined();
    expect(readReframe("nope", 10)).toBeUndefined();
  });
});
