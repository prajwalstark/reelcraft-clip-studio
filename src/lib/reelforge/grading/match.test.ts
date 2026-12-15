import { describe, expect, it } from "vitest";
import {
  gradeBeforeMatch,
  histogram,
  matchCurve,
  matchFrames,
  matchGrade,
  meanRgb,
  quantile,
  type Pixels,
} from "./match";
import {
  applyColorGrade,
  bakeCurves,
  NEUTRAL_GRADE,
  primaryParams,
  readColorGrade,
  type ColorGrade,
} from "./primaries";
import type { Rgb } from "./looks";

/** A deterministic "scene": a varied spread of colours across the range. */
function scene(n = 4096, seed = 7): Pixels {
  const px = new Uint8ClampedArray(n * 4);
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < n; i++) {
    const l = rnd();
    px[i * 4] = Math.round(255 * Math.min(1, l * (0.7 + 0.6 * rnd())));
    px[i * 4 + 1] = Math.round(255 * Math.min(1, l * (0.7 + 0.5 * rnd())));
    px[i * 4 + 2] = Math.round(255 * Math.min(1, l * (0.6 + 0.6 * rnd())));
    px[i * 4 + 3] = 255;
  }
  return px;
}

function graded(px: Pixels, g: ColorGrade): Pixels {
  const p = primaryParams(g);
  const t = Object.keys(g.curves).length ? bakeCurves(g.curves) : null;
  const out = new Uint8ClampedArray(px.length);
  for (let i = 0; i < px.length; i += 4) {
    const c = applyColorGrade([px[i]! / 255, px[i + 1]! / 255, px[i + 2]! / 255] as Rgb, p, t);
    out[i] = Math.round(c[0] * 255);
    out[i + 1] = Math.round(c[1] * 255);
    out[i + 2] = Math.round(c[2] * 255);
    out[i + 3] = px[i + 3]!;
  }
  return out;
}

const warmBright: ColorGrade = {
  ...NEUTRAL_GRADE,
  temperature: 0.6,
  tint: -0.2,
  gain: { x: 0, y: 0, master: 0.35 },
  contrast: 1.15,
};

describe("colour match", () => {
  it("finds quantiles inside the histogram", () => {
    const bins = new Float64Array(256);
    bins[64] = 50;
    bins[192] = 50;
    expect(quantile(bins, 0.25)).toBeCloseTo(64 / 255, 2);
    expect(quantile(bins, 0.75)).toBeCloseTo(192 / 255, 2);
    expect(quantile(new Float64Array(256), 0.3)).toBe(0.3);
  });

  it("recovers a known grade: the matched clip's distribution lands on the reference", () => {
    const target = scene();
    const reference = graded(scene(4096, 99), warmBright); // same kind of scene, other pixels
    const g = matchFrames({ frames: [target] }, { frames: [reference] });
    expect(g).not.toBeNull();
    const after = histogram([target], g);
    const ref = histogram([reference], null);
    const [mr, mg, mb] = meanRgb(after);
    const [rr, rg, rb] = meanRgb(ref);
    expect(Math.abs(mr - rr)).toBeLessThan(0.015);
    expect(Math.abs(mg - rg)).toBeLessThan(0.015);
    expect(Math.abs(mb - rb)).toBeLessThan(0.015);
    for (const q of [0.1, 0.5, 0.9])
      for (let c = 0; c < 3; c++)
        expect(Math.abs(quantile(after[c]!, q) - quantile(ref[c]!, q))).toBeLessThan(0.03);
  });

  it("makes editable curves: ≤16 points, ascending, monotone, inside 0..1, valid project data", () => {
    const g = matchFrames({ frames: [scene()] }, { frames: [graded(scene(), warmBright)] })!;
    for (const k of ["r", "g", "b"] as const) {
      const pts = g.curves[k]!;
      expect(pts.length).toBeGreaterThanOrEqual(2);
      expect(pts.length).toBeLessThanOrEqual(16);
      for (let i = 1; i < pts.length; i++) {
        expect(pts[i]![0]).toBeGreaterThan(pts[i - 1]![0]);
        expect(pts[i]![1]).toBeGreaterThanOrEqual(pts[i - 1]![1]);
      }
      for (const [x, y] of pts) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(1);
      }
    }
    expect(readColorGrade(JSON.parse(JSON.stringify(g)))).toEqual(g);
  });

  it("is the identity when the clips already match", () => {
    const px = scene();
    expect(matchFrames({ frames: [px] }, { frames: [px] })).toBeNull();
  });

  it("keeps the rest of the target's grade and measures it before the R/G/B curves", () => {
    const current: ColorGrade = {
      ...NEUTRAL_GRADE,
      saturation: 1.3,
      curves: {
        y: [
          [0, 0.05],
          [1, 1],
        ],
        r: [
          [0, 0],
          [0.5, 0.8],
          [1, 1],
        ],
        hueSat: [
          [0, 0.6],
          [1, 0.6],
        ],
      },
    };
    const before = gradeBeforeMatch(current)!;
    expect(before.curves).toEqual({
      y: [
        [0, 0.05],
        [1, 1],
      ],
    });
    expect(before.saturation).toBe(1.3);
    const g = matchFrames(
      { frames: [scene()], grade: current },
      { frames: [graded(scene(), warmBright)] },
    )!;
    expect(g.saturation).toBe(1.3);
    expect(g.curves.y).toEqual(current.curves.y);
    expect(g.curves.hueSat).toEqual(current.curves.hueSat);
    expect(g.curves.r).not.toEqual(current.curves.r); // replaced by the match
    // Measuring the reference through its own grade: matching to an ungraded clip that carries
    // the grade is the same as matching to the pre-graded pixels.
    const base = scene(4096, 3);
    const a = matchFrames({ frames: [scene()] }, { frames: [base], grade: warmBright });
    const b = matchFrames({ frames: [scene()] }, { frames: [graded(base, warmBright)] });
    for (const k of ["r", "g", "b"] as const)
      a!.curves[k]!.forEach(([, y], i) => expect(y).toBeCloseTo(b!.curves[k]![i]![1], 1));
  });

  it("limits slopes so a narrow target never posterises", () => {
    const narrow = new Float64Array(256);
    for (let i = 100; i < 130; i++) narrow[i] = 10; // a flat, low-contrast shot
    const wide = new Float64Array(256).fill(10);
    const c = matchCurve(narrow, wide)!;
    for (let i = 1; i < c.length; i++) {
      const s = (c[i]![1] - c[i - 1]![1]) / (c[i]![0] - c[i - 1]![0]);
      expect(s).toBeLessThanOrEqual(4.01);
    }
  });

  it("blends with the identity by amount, and ignores transparent pixels", () => {
    const t = histogram([scene()], null);
    const r = histogram([graded(scene(), warmBright)], null);
    const full = matchGrade(null, t, r, 1)!;
    const half = matchGrade(null, t, r, 0.5)!;
    const mid = (g: ColorGrade) => g.curves.r!.find(([x]) => x > 0.4)!;
    const [x, yFull] = mid(full);
    const yHalf = half.curves.r!.find(([hx]) => hx === x)![1];
    expect(yHalf).toBeCloseTo((x + yFull) / 2, 2);
    expect(matchGrade(null, t, r, 0)).toBeNull();

    const clear = scene();
    for (let i = 0; i < clear.length; i += 8) clear[i + 3] = 0;
    const counted = histogram([clear], null)[0].reduce((a, b) => a + b, 0);
    expect(counted).toBe(2048);
  });

  it("explains an empty sample", () => {
    expect(() => matchFrames({ frames: [] }, { frames: [scene()] })).toThrow(/No picture/);
  });
});
