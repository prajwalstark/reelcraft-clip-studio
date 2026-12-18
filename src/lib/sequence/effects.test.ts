import { describe, expect, it } from "vitest";
import {
  VIGNETTE_INNER,
  blurPixels,
  boxesForGauss,
  sharpenPixels,
  vignetteAt,
  vignetteStops,
} from "./effects";
import { valueAt } from "./keyframes";
import { addItem, fresh, parseSequence, patchItem, splitItem, type Sequence } from "./model";

/** A w×h grey image with a single-channel pattern from `f(x, y)` (0…255), opaque. */
function image(w: number, h: number, f: (x: number, y: number) => number) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4,
        v = f(x, y);
      d.set([v, v, v, 255], i);
    }
  return d;
}
const at = (d: Uint8ClampedArray, w: number, x: number, y: number, ch = 0) =>
  d[(y * w + x) * 4 + ch]!;

describe("blur", () => {
  it("approximates a Gaussian with three boxes", () => {
    const r = boxesForGauss(5);
    expect(r).toHaveLength(3);
    // Box variance (2r+1)²−1)/12 summed over passes ≈ σ².
    const variance = r.reduce((sum, x) => sum + ((2 * x + 1) ** 2 - 1) / 12, 0);
    expect(Math.abs(variance - 25)).toBeLessThan(3);
  });
  it("spreads an edge symmetrically, keeps flat areas and repeats the picture's borders", () => {
    const w = 80,
      h = 20;
    const d = image(w, h, (x) => (x < 40 ? 0 : 200));
    blurPixels(d, w, h, 4);
    // Flat areas and the far borders keep their value (edges repeat, no fade to black).
    expect(at(d, w, 0, 10)).toBe(0);
    expect(at(d, w, 79, 10)).toBe(200);
    expect(at(d, w, 79, 0)).toBe(200);
    // The step becomes a smooth ramp centred on it.
    expect(Math.abs(at(d, w, 39, 10) + at(d, w, 40, 10) - 200)).toBeLessThanOrEqual(2);
    expect(at(d, w, 36, 10)).toBeGreaterThan(10);
    expect(at(d, w, 36, 10)).toBeLessThan(at(d, w, 38, 10));
    // Alpha stays opaque.
    expect(at(d, w, 40, 10, 3)).toBe(255);
  });
  it("doesn't darken colour next to transparent areas", () => {
    const w = 40,
      h = 4;
    const d = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const x = i % w;
      if (x < 20) d.set([255, 255, 255, 255], i * 4);
    }
    blurPixels(d, w, h, 3);
    // Half-transparent pixels at the edge stay white, not grey.
    const i = (2 * w + 20) * 4;
    expect(d[i + 3]).toBeGreaterThan(40);
    expect(d[i + 3]).toBeLessThan(215);
    expect(d[i]).toBeGreaterThan(250);
  });
});

describe("sharpen", () => {
  it("raises contrast at edges and leaves flat areas alone", () => {
    const w = 10,
      h = 6;
    const d = image(w, h, (x) => (x < 5 ? 100 : 150));
    sharpenPixels(d, w, h, 1);
    expect(at(d, w, 0, 3)).toBe(100);
    expect(at(d, w, 9, 3)).toBe(150);
    expect(at(d, w, 4, 3)).toBeLessThan(100);
    expect(at(d, w, 5, 3)).toBeGreaterThan(150);
    const soft = image(w, h, (x) => (x < 5 ? 100 : 150));
    sharpenPixels(soft, w, h, 0.3);
    expect(at(soft, w, 4, 3)).toBeGreaterThan(at(d, w, 4, 3));
    expect(at(soft, w, 4, 3)).toBeLessThan(100);
  });
});

describe("vignette", () => {
  it("is clear in the middle and darkest in the corners", () => {
    expect(vignetteAt(0, 0)).toBe(0);
    expect(vignetteAt(VIGNETTE_INNER, 0)).toBe(0);
    expect(vignetteAt(1, 1)).toBeCloseTo(1);
    expect(vignetteAt(1, 0)).toBeGreaterThan(0.2);
    expect(vignetteAt(1, 0)).toBeLessThan(0.8);
    const stops = vignetteStops();
    expect(stops[0]).toEqual([VIGNETTE_INNER / Math.SQRT2, 0]);
    expect(stops.at(-1)![0]).toBeCloseTo(1);
    expect(stops.at(-1)![1]).toBeCloseTo(1);
  });
});

describe("effects on clips", () => {
  function seq(): Sequence {
    const s = fresh();
    s.assets = [
      {
        id: "cam",
        name: "cam.mp4",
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
    return addItem(s, "cam", "V1", 0);
  }
  it("are clamped, dropped at zero, saved and validated", () => {
    let s = seq();
    const id = s.items[0]!.id;
    s = patchItem(s, id, { blur: 1.5, sharpen: 0.25, vignette: 0 });
    expect(s.items[0]).toMatchObject({ blur: 1, sharpen: 0.25 });
    expect("vignette" in s.items[0]!).toBe(false);
    const saved = JSON.parse(JSON.stringify(s)) as Sequence;
    expect(parseSequence(saved).items[0]).toMatchObject({ blur: 1, sharpen: 0.25 });
    expect(() =>
      parseSequence({ ...saved, items: [{ ...saved.items[0]!, vignette: 2 }] }),
    ).toThrow();
  });
  it("animate with keyframes, which split with the clip", () => {
    let s = seq();
    const id = s.items[0]!.id;
    s = patchItem(s, id, {
      keys: {
        blur: [
          { f: 0, v: 1 },
          { f: 100, v: 0 },
        ],
      },
    });
    expect(valueAt(s.items[0]!.keys!.blur, 0, 50)).toBeCloseTo(0.5);
    s = splitItem(s, id, 50);
    const tail = s.items.find((c) => c.start === 50)!;
    expect(valueAt(tail.keys!.blur, 0, 0)).toBeCloseTo(0.5);
    expect(valueAt(tail.keys!.blur, 0, 50)).toBeCloseTo(0);
  });
});
