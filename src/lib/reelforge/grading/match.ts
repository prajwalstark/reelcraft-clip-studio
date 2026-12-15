// Colour match ("shot match"): make one clip look like a reference by matching the tonal
// distribution of each channel. The result is an ordinary, editable grade — R, G and B custom
// curves built from quantile (histogram) matching — so it previews, exports and can be fine-
// tuned like any hand-made grade.
import type { Rgb } from "./looks";
import {
  applyColorGrade,
  bakeCurves,
  curvesActive,
  gradeActive,
  gradeKept,
  NEUTRAL_GRADE,
  primaryParams,
  type ColorGrade,
  type CurvePoints,
} from "./primaries";

/** Pixels to match: RGBA bytes, as from `ImageData.data`. */
export type Pixels = Uint8ClampedArray;
export const BINS = 256;
/** One 256-bin histogram per channel (R, G, B). */
export type Histogram = [Float64Array, Float64Array, Float64Array];

const MATCH_CHANNELS = ["r", "g", "b"] as const;

/**
 * The grade a clip's pixels are measured through. Matching rewrites the R/G/B curves, and the
 * hue/sat curves run after them, so only the stages before the R/G/B curves count.
 */
export function gradeBeforeMatch(g: ColorGrade | null | undefined): ColorGrade | null {
  if (!g) return null;
  const curves = g.curves.y ? { y: g.curves.y } : {};
  const out = { ...g, curves };
  return gradeActive(out) ? out : null;
}

const inc = (bins: Float64Array, i: number) => {
  bins[i] = bins[i]! + 1;
};

/**
 * Histogram of every opaque pixel after `grade` (as the viewer sees it, before any look).
 * Fully transparent pixels — e.g. the empty part of a PNG — are ignored.
 */
export function histogram(frames: Pixels[], grade: ColorGrade | null | undefined): Histogram {
  const h: Histogram = [new Float64Array(BINS), new Float64Array(BINS), new Float64Array(BINS)];
  const g = grade && gradeActive(grade) ? grade : null;
  const params = g ? primaryParams(g) : null;
  const table = g && curvesActive(g.curves) ? bakeCurves(g.curves) : null;
  const bin = (v: number) => Math.min(BINS - 1, Math.max(0, Math.round(v * (BINS - 1))));
  for (const px of frames) {
    for (let i = 0; i + 3 < px.length; i += 4) {
      if (px[i + 3] === 0) continue;
      if (!params) {
        inc(h[0], px[i]!);
        inc(h[1], px[i + 1]!);
        inc(h[2], px[i + 2]!);
        continue;
      }
      const c = applyColorGrade(
        [px[i]! / 255, px[i + 1]! / 255, px[i + 2]! / 255] as Rgb,
        params,
        table,
      );
      inc(h[0], bin(c[0]));
      inc(h[1], bin(c[1]));
      inc(h[2], bin(c[2]));
    }
  }
  return h;
}

const total = (bins: Float64Array) => bins.reduce((a, b) => a + b, 0);

/** The value (0..1) below which a fraction `q` of the histogram lies, interpolated within bins. */
export function quantile(bins: Float64Array, q: number): number {
  const n = total(bins);
  if (n <= 0) return q;
  const want = Math.min(1, Math.max(0, q)) * n;
  let acc = 0;
  for (let i = 0; i < bins.length; i++) {
    const next = acc + bins[i]!;
    if (next >= want && bins[i]! > 0) {
      // Spread each bin's pixels evenly across the bin's width.
      const f = (want - acc) / bins[i]!;
      return Math.min(1, Math.max(0, (i - 0.5 + f) / (bins.length - 1)));
    }
    acc = next;
  }
  return 1;
}

/** Fractions of pixels at which the two distributions are pinned together. */
const LEVELS = [0.005, 0.03, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 0.97, 0.995];
/** Closest two curve points may sit, horizontally. */
const MIN_GAP = 0.02;
/** Steepest/flattest a matched curve may get, so it never posterises or crushes. */
const MAX_SLOPE = 4;
const MIN_SLOPE = 0.25;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round = (v: number) => Math.round(v * 1e4) / 1e4;

/**
 * A monotone curve (≤ 16 points) mapping the target channel's distribution onto the
 * reference's. `amount` blends it with the identity (1 = full match). Null when the result is
 * the identity or either side has no pixels.
 */
export function matchCurve(
  target: Float64Array,
  reference: Float64Array,
  amount = 1,
): CurvePoints | null {
  if (total(target) <= 0 || total(reference) <= 0) return null;
  const raw: [number, number][] = [];
  for (const q of LEVELS) {
    const x = quantile(target, q);
    const y = quantile(reference, q);
    const last = raw.at(-1);
    // A flat stretch of the target (many pixels on one value) gives one point, not several.
    if (last && x - last[0] < MIN_GAP) continue;
    raw.push([x, y]);
  }
  if (raw.length < 2) {
    // A flat target (one value): shift it to the reference's middle.
    const x = raw[0]?.[0] ?? quantile(target, 0.5);
    const shift = quantile(reference, 0.5) - x;
    raw.splice(
      0,
      raw.length,
      [Math.max(0, x - 0.1), clamp01(x - 0.1 + shift)],
      [Math.min(1, x + 0.1), clamp01(x + 0.1 + shift)],
    );
  }
  // Limit slopes, walking outward from the median so the mid-tones stay closest to the target.
  const mid = raw.reduce(
    (best, p, i) => (Math.abs(p[0] - 0.5) < Math.abs(raw[best]![0] - 0.5) ? i : best),
    0,
  );
  const pts = raw.map(([x, y]) => [x, y] as [number, number]);
  for (let i = mid + 1; i < pts.length; i++) {
    const dx = pts[i]![0] - pts[i - 1]![0];
    const dy = pts[i]![1] - pts[i - 1]![1];
    pts[i]![1] = pts[i - 1]![1] + Math.min(dx * MAX_SLOPE, Math.max(dx * MIN_SLOPE, dy));
  }
  for (let i = mid - 1; i >= 0; i--) {
    const dx = pts[i + 1]![0] - pts[i]![0];
    const dy = pts[i + 1]![1] - pts[i]![1];
    pts[i]![1] = pts[i + 1]![1] - Math.min(dx * MAX_SLOPE, Math.max(dx * MIN_SLOPE, dy));
  }
  // Extend to the ends of the range along the outer segments' slopes.
  const [x0, y0] = pts[0]!;
  const [x1, y1] = pts[1]!;
  if (x0 > 0.005) pts.unshift([0, y0 - (x0 * (y1 - y0)) / (x1 - x0)]);
  const [xa, ya] = pts.at(-2)!;
  const [xb, yb] = pts.at(-1)!;
  if (xb < 0.995) pts.push([1, yb + ((1 - xb) * (yb - ya)) / (xb - xa)]);
  const a = Math.min(1, Math.max(0, amount));
  const out: CurvePoints = pts.map(([x, y]) => [
    round(clamp01(x)),
    round(clamp01(x + (y - x) * a)),
  ]);
  // Clamping into 0..1 can leave equal neighbours; keep it non-decreasing.
  for (let i = 1; i < out.length; i++) out[i]![1] = Math.max(out[i]![1], out[i - 1]![1]);
  const identity = out.every(([x, y]) => Math.abs(x - y) < 0.004);
  return identity ? null : out;
}

/**
 * The target's grade with its R/G/B curves replaced by the match. Everything else the user
 * set (wheels, Y curve, hue/sat curves) is kept. Null when the result is neutral.
 */
export function matchGrade(
  current: ColorGrade | null | undefined,
  target: Histogram,
  reference: Histogram,
  amount = 1,
): ColorGrade | null {
  const base = current ?? NEUTRAL_GRADE;
  const curves = { ...base.curves };
  MATCH_CHANNELS.forEach((k, i) => {
    const c = matchCurve(target[i]!, reference[i]!, amount);
    if (c) curves[k] = c;
    else delete curves[k];
  });
  const out: ColorGrade = { ...base, curves };
  return gradeKept(out) ? out : null;
}

/** Mean of each channel, for summaries and tests. */
export function meanRgb(h: Histogram): Rgb {
  return h.map((bins) => {
    const n = total(bins);
    let s = 0;
    for (let i = 0; i < bins.length; i++) s += bins[i]! * i;
    return n > 0 ? s / n / (bins.length - 1) : 0;
  }) as Rgb;
}

/**
 * The whole match from sampled frames: measure the reference as the viewer sees it (its full
 * grade) and the target before its R/G/B curves, then build the target's new grade.
 */
export function matchFrames(
  target: { frames: Pixels[]; grade?: ColorGrade | null | undefined },
  reference: { frames: Pixels[]; grade?: ColorGrade | null | undefined },
  amount = 1,
): ColorGrade | null {
  const t = histogram(target.frames, gradeBeforeMatch(target.grade));
  const r = histogram(reference.frames, reference.grade);
  if (total(t[0]) <= 0) throw new Error("No picture to match in this clip.");
  if (total(r[0]) <= 0) throw new Error("No picture in the reference.");
  return matchGrade(target.grade, t, r, amount);
}

/** Toast text for a finished match; `looks` notes when a LUT look sits on top of either clip. */
export function matchSummary(target: string, reference: string, changed: boolean, looks = false) {
  const text = changed
    ? `Matched ${target} to ${reference}. Fine-tune the R, G and B curves, or Undo.`
    : `${target} already matches ${reference}; nothing changed.`;
  return looks ? `${text} Looks (LUTs) are applied after the match and aren't part of it.` : text;
}
