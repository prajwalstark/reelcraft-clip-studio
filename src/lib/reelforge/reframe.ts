// Auto-reframe: follow the subject of a landscape video inside a narrower crop (9:16, 1:1).
// Pure logic (no DOM): choosing the subject in each analysed frame, a "visual interest" point
// for frames without faces or people, scene-cut detection, and turning those targets into a
// calm camera path stored as keyframes. Shared by the analysis, preview, export and tests.
import { computeLayout, type Clip, type Framing } from "./core";

/**
 * A keyframe of the reframe path: at source second `t`, the crop is centred on (`x`, `y`) of the
 * source picture (0..1 each). Stored as a point in the picture rather than a pan setting, so
 * changing the aspect or zoom afterwards keeps the subject centred.
 */
export interface ReframeKey {
  t: number;
  x: number;
  y: number;
}
export type ReframeFollow = "subject" | "interest";
export type ReframeCamera = "calm" | "responsive";
export interface Reframe {
  keys: ReframeKey[];
  follow?: ReframeFollow;
  camera?: ReframeCamera;
}

/** A detected thing in an analysed frame, in source coordinates (0..1). */
export interface Detection {
  kind: "face" | "person" | "animal" | "object";
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}
/** What the analysis found at one moment of the clip. */
export interface ReframeSample {
  t: number;
  detections: Detection[];
  /** Where the picture draws the eye, from contrast, edges and motion (always present). */
  interest: { x: number; y: number } | null;
}
export interface Target {
  x: number;
  y: number;
  kind: Detection["kind"] | "interest";
}

export const MAX_REFRAME_KEYS = 5000;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

/** The crop window's size as fractions of the source picture (1 = no room to pan that way). */
export function cropWindow(srcW: number, srcH: number, outW: number, outH: number, f: Framing) {
  const l = computeLayout(srcW, srcH, outW, outH, { ...f, fx: 0.5, fy: 0.5 });
  return { w: Math.min(1, outW / l.dw), h: Math.min(1, outH / l.dh) };
}

/** The pan setting (Focus X or Y) that centres a crop of size `win` on `centre`. */
export const panFor = (centre: number, win: number) =>
  win >= 0.999 ? 0.5 : clamp01((centre - win / 2) / (1 - win));
/** The point a pan setting centres on (the inverse of `panFor`). */
export const centreFor = (pan: number, win: number) =>
  win >= 0.999 ? 0.5 : win / 2 + clamp01(pan) * (1 - win);

/** The path's centre at source second `t`: linear between keys, held before the first and after the last. */
export function pathAt(keys: readonly ReframeKey[], t: number): { x: number; y: number } | null {
  if (!keys.length) return null;
  const first = keys[0]!,
    last = keys[keys.length - 1]!;
  if (t <= first.t) return { x: first.x, y: first.y };
  if (t >= last.t) return { x: last.x, y: last.y };
  let lo = 0,
    hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  const a = keys[lo]!,
    b = keys[hi]!;
  const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
  return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) };
}

/** The clip's framing at source second `t`, following its reframe path when it has one. */
export function reframedFraming(
  clip: Pick<Clip, "reframe">,
  f: Framing,
  t: number,
  srcW: number,
  srcH: number,
  outW: number,
  outH: number,
): Framing {
  const at = clip.reframe ? pathAt(clip.reframe.keys, t) : null;
  if (!at || f.fit !== "fill") return f;
  const win = cropWindow(srcW, srcH, outW, outH, f);
  return { ...f, fx: panFor(at.x, win.w), fy: panFor(at.y, win.h) };
}

/** Add or replace (within half a frame at 30 fps) the key at `t`, keeping keys in time order. */
export function setKeyAt(keys: readonly ReframeKey[], t: number, x: number, y: number) {
  const key = { t: round3(t), x: round4(clamp01(x)), y: round4(clamp01(y)) };
  const rest = keys.filter((k) => Math.abs(k.t - t) > 1 / 60);
  return [...rest, key].sort((a, b) => a.t - b.t);
}
export const removeKeyAt = (keys: readonly ReframeKey[], t: number) =>
  keys.filter((k) => Math.abs(k.t - t) > 1 / 60);
/** The key at `t` (within half a frame), if any. */
export const keyAt = (keys: readonly ReframeKey[], t: number) =>
  keys.find((k) => Math.abs(k.t - t) <= 1 / 60);

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const round4 = (v: number) => Math.round(v * 10000) / 10000;

// ---------- Choosing the subject ----------

const area = (d: Detection) => d.w * d.h;
function union(ds: readonly Detection[]) {
  const x0 = Math.min(...ds.map((d) => d.x - d.w / 2)),
    x1 = Math.max(...ds.map((d) => d.x + d.w / 2)),
    y0 = Math.min(...ds.map((d) => d.y - d.h / 2)),
    y1 = Math.max(...ds.map((d) => d.y + d.h / 2));
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
}

/**
 * Where to point the camera in one frame: faces first, then people, then animals, then other
 * objects, then the visual-interest point. When everything of that kind fits in the crop, the
 * crop takes in all of it; otherwise it follows the most prominent one, preferring whichever is
 * closest to where it was looking (so it doesn't flip between two people).
 */
export function pickTarget(
  sample: ReframeSample,
  previous: { x: number; y: number } | null,
  win: { w: number; h: number },
): Target | null {
  for (const kind of ["face", "person", "animal", "object"] as const) {
    const found = sample.detections.filter((d) => d.kind === kind && d.w > 0 && d.h > 0);
    if (!found.length) continue;
    // Ignore specks next to the main subject (a face in a crowd far behind).
    const biggest = Math.max(...found.map(area));
    const main = found.filter((d) => area(d) >= biggest * 0.2);
    const all = union(main);
    let box: { x: number; y: number; w: number; h: number };
    if (all.w <= win.w * 0.9) box = all;
    else {
      const weight = (d: Detection) => {
        const near = previous ? Math.abs(d.x - previous.x) < win.w / 2 : false;
        return area(d) * d.score * (near ? 2 : 1);
      };
      box = main.reduce((a, b) => (weight(b) > weight(a) ? b : a));
    }
    // Keep faces a little above the middle of the crop, with room below for the shoulders.
    const y = kind === "face" ? box.y + win.h * 0.1 : box.y;
    return { x: box.x, y, kind };
  }
  return sample.interest ? { ...sample.interest, kind: "interest" } : null;
}

// ---------- Visual interest (no models) ----------

/** Value at fraction `q` of a sorted copy of `a`. */
function quantile(a: Float32Array, q: number) {
  const s = Float32Array.from(a).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))] ?? 0;
}
function boxBlur(src: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(src.length),
    out = new Float32Array(src.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0,
        n = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++, n++) s += src[y * w + k]!;
      tmp[y * w + x] = s / n;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0,
        n = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++, n++) s += tmp[k * w + x]!;
      out[y * w + x] = s / n;
    }
  return out;
}
const luma = (px: Uint8ClampedArray, w: number, h: number) => {
  const l = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++)
    l[i] = 0.2126 * px[i * 4]! + 0.7152 * px[i * 4 + 1]! + 0.0722 * px[i * 4 + 2]!;
  return l;
};

/**
 * Where a small RGBA frame draws the eye: colour contrast against the frame's average, edge
 * density and (given the previous frame) motion, each normalised and mixed, with a mild pull
 * toward the centre. Returns the centre of the strongest 15% (0..1), or null for a flat frame.
 */
export function interestPoint(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  previous?: Uint8ClampedArray | null,
): { x: number; y: number } | null {
  const n = w * h;
  let mr = 0,
    mg = 0,
    mb = 0;
  for (let i = 0; i < n; i++) {
    mr += px[i * 4]!;
    mg += px[i * 4 + 1]!;
    mb += px[i * 4 + 2]!;
  }
  mr /= n;
  mg /= n;
  mb /= n;
  const contrast = new Float32Array(n);
  for (let i = 0; i < n; i++)
    contrast[i] = Math.hypot(px[i * 4]! - mr, px[i * 4 + 1]! - mg, px[i * 4 + 2]! - mb);
  const l = luma(px, w, h);
  const edges = new Float32Array(n);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      edges[i] = Math.hypot(l[i + 1]! - l[i - 1]!, l[i + w]! - l[i - w]!);
    }
  const maps: [Float32Array, number][] = [
    [boxBlur(contrast, w, h, 1), 0.45],
    [boxBlur(edges, w, h, 2), 0.3],
  ];
  if (previous && previous.length === px.length) {
    const lp = luma(previous, w, h);
    const motion = new Float32Array(n);
    for (let i = 0; i < n; i++) motion[i] = Math.abs(l[i]! - lp[i]!);
    maps.push([boxBlur(motion, w, h, 2), 0.25]);
  }
  const score = new Float32Array(n);
  let weights = 0;
  for (const [m, weight] of maps) {
    const top = quantile(m, 0.99);
    // A map with nothing in it (a static frame's motion) doesn't count.
    if (top < 4) continue;
    weights += weight;
    for (let i = 0; i < n; i++) score[i] = score[i]! + weight * Math.min(1, m[i]! / top);
  }
  if (!weights) return null;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5) / w - 0.5,
        dy = (y + 0.5) / h - 0.5;
      score[y * w + x] = score[y * w + x]! * (0.75 + 0.25 * Math.exp(-(dx * dx + dy * dy) / 0.18));
    }
  const cut = quantile(score, 0.85);
  let sx = 0,
    sy = 0,
    sw = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = score[y * w + x]! - cut;
      if (v <= 0) continue;
      sx += v * (x + 0.5);
      sy += v * (y + 0.5);
      sw += v;
    }
  return sw > 0 ? { x: sx / sw / w, y: sy / sw / h } : null;
}

// ---------- Scene cuts ----------

/** A 3×16-bin colour histogram of a small RGBA frame, normalised to sum 1 per channel. */
export function histogram(px: Uint8ClampedArray) {
  const hist = new Float32Array(48),
    n = px.length / 4;
  for (let i = 0; i < n; i++) {
    hist[px[i * 4]! >> 4] = hist[px[i * 4]! >> 4]! + 1;
    hist[16 + (px[i * 4 + 1]! >> 4)] = hist[16 + (px[i * 4 + 1]! >> 4)]! + 1;
    hist[32 + (px[i * 4 + 2]! >> 4)] = hist[32 + (px[i * 4 + 2]! >> 4)]! + 1;
  }
  for (let i = 0; i < 48; i++) hist[i] = hist[i]! / n;
  return hist;
}
/** How different two histograms are: 0 (same) to 1 (nothing in common). */
export function histogramDistance(a: Float32Array, b: Float32Array) {
  let d = 0;
  for (let i = 0; i < 48; i++) d += Math.abs(a[i]! - b[i]!);
  return d / 6;
}
/** Above this a change between neighbouring samples is a scene cut. */
export const CUT_DISTANCE = 0.35;

// ---------- The camera path ----------

const CAMERA = {
  // Dead zone (fraction of the crop's width): smaller moves don't move the camera.
  calm: { deadZone: 0.22, sigma: 0.7 },
  responsive: { deadZone: 0.1, sigma: 0.3 },
};

/**
 * Gaussian-weighted local linear fit: smooths like a Gaussian blur in the middle of a shot, but
 * near the shot's ends (where only one side is known) it follows the trend instead of lagging
 * behind a subject that's still moving.
 */
function gaussian(v: readonly number[], times: readonly number[], sigma: number) {
  return v.map((_, i) => {
    let sw = 0,
      sd = 0,
      sdd = 0,
      sv = 0,
      sdv = 0;
    for (let j = 0; j < v.length; j++) {
      const d = times[j]! - times[i]!;
      if (Math.abs(d) > sigma * 3) continue;
      const wt = Math.exp(-(d * d) / (2 * sigma * sigma));
      sw += wt;
      sd += wt * d;
      sdd += wt * d * d;
      sv += wt * v[j]!;
      sdv += wt * d * v[j]!;
    }
    const det = sw * sdd - sd * sd;
    // The fitted line's value at this sample (plain weighted mean when there's no spread).
    return det > 1e-9 ? (sv * sdd - sd * sdv) / det : sv / sw;
  });
}
const median3 = (v: readonly number[]) =>
  v.map((x, i) =>
    i === 0 || i === v.length - 1 ? x : [v[i - 1]!, x, v[i + 1]!].sort((a, b) => a - b)[1]!,
  );

/** Hold the camera still until the subject leaves the dead zone, then re-centre on it. */
function lazy(v: readonly number[], deadZone: number) {
  let cam = v[0]!;
  return v.map((x) => {
    if (Math.abs(x - cam) > deadZone) cam = x;
    return cam;
  });
}

/** Ramer–Douglas–Peucker on (t, x, y): the fewest keys that stay within `tolerance` of the path. */
function simplify(points: ReframeKey[], tolerance: number): ReframeKey[] {
  if (points.length <= 2) return points;
  const a = points[0]!,
    b = points[points.length - 1]!;
  let worst = 0,
    at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const k = b.t > a.t ? (p.t - a.t) / (b.t - a.t) : 0;
    const d = Math.max(Math.abs(p.x - lerp(a.x, b.x, k)), Math.abs(p.y - lerp(a.y, b.y, k)));
    if (d > worst) {
      worst = d;
      at = i;
    }
  }
  if (worst <= tolerance) return [a, b];
  return [
    ...simplify(points.slice(0, at + 1), tolerance).slice(0, -1),
    ...simplify(points.slice(at), tolerance),
  ];
}

export interface PathResult {
  keys: ReframeKey[];
  /** Share of samples that followed a face, a person/animal/object, or visual interest. */
  coverage: { face: number; person: number; object: number; interest: number; none: number };
}

/**
 * The camera path for analysed samples (in time order), as keys of the crop's centre. Each shot
 * (between `cuts`, source seconds) is smoothed on its own and the camera cuts with the picture.
 * Within a shot the camera holds still while the subject stays in the dead zone, then pans to
 * it smoothly; it never pans past the picture's edges.
 */
export function buildPath(
  samples: readonly ReframeSample[],
  cuts: readonly number[],
  win: { w: number; h: number },
  camera: ReframeCamera = "calm",
): PathResult {
  const coverage = { face: 0, person: 0, object: 0, interest: 0, none: 0 };
  if (!samples.length) return { keys: [], coverage };
  const { deadZone, sigma } = CAMERA[camera];
  const keys: ReframeKey[] = [];
  const sorted = [...cuts].sort((a, b) => a - b);
  const shots: ReframeSample[][] = [];
  let c = 0;
  for (const s of samples) {
    let fresh = !shots.length;
    while (c < sorted.length && s.t >= sorted[c]!) {
      fresh = true;
      c++;
    }
    if (fresh) shots.push([]);
    shots[shots.length - 1]!.push(s);
  }
  let previous: { x: number; y: number } | null = null;
  shots.forEach((shot, index) => {
    const targets = shot.map((s) => {
      const t = pickTarget(s, previous, win);
      if (t) previous = t;
      const k = t?.kind;
      if (k === "face") coverage.face++;
      else if (k === "person" || k === "animal") coverage.person++;
      else if (k === "object") coverage.object++;
      else if (k === "interest") coverage.interest++;
      else coverage.none++;
      return t;
    });
    // Frames where nothing was found keep the nearest known target (or the centre).
    const known = targets.findIndex((t) => t);
    const fill = (pick: (t: Target) => number, fallback: number) => {
      let last = known >= 0 ? pick(targets[known]!) : fallback;
      return targets.map((t) => (t ? (last = pick(t)) : last));
    };
    const times = shot.map((s) => s.t);
    const path = (raw: number[], size: number) => {
      if (size >= 0.999) return raw.map(() => 0.5);
      const smooth = gaussian(lazy(median3(raw), deadZone * size), times, sigma);
      return smooth.map((v) => Math.min(1 - size / 2, Math.max(size / 2, v)));
    };
    const xs = path(
        fill((t) => t.x, 0.5),
        win.w,
      ),
      ys = path(
        fill((t) => t.y, 0.5),
        win.h,
      );
    const points = shot.map((s, i) => ({ t: round3(s.t), x: round4(xs[i]!), y: round4(ys[i]!) }));
    const simple = simplify(points, 0.004);
    // A shot after a cut starts exactly at the cut, so the camera cuts with the picture.
    if (index > 0) {
      const cut = sorted.filter((x) => x <= shot[0]!.t).pop();
      const prev = keys[keys.length - 1];
      if (cut !== undefined && prev && cut > prev.t) {
        keys.push({ ...prev, t: round3(Math.max(prev.t, cut - 0.001)) });
        simple[0] = { ...simple[0]!, t: round3(cut) };
      }
    }
    keys.push(...simple);
  });
  const n = samples.length;
  for (const k of Object.keys(coverage) as (keyof typeof coverage)[]) coverage[k] /= n;
  return { keys: keys.slice(0, MAX_REFRAME_KEYS), coverage };
}

/** A saved reframe, checked and tidied (keys sorted and inside 0..duration), or undefined. */
export function readReframe(value: unknown, duration: number): Reframe | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Partial<Reframe>;
  if (!Array.isArray(v.keys)) return undefined;
  const keys = v.keys
    .filter(
      (k): k is ReframeKey =>
        !!k &&
        Number.isFinite(k.t) &&
        Number.isFinite(k.x) &&
        Number.isFinite(k.y) &&
        k.t >= 0 &&
        k.t <= duration + 0.001,
    )
    .slice(0, MAX_REFRAME_KEYS)
    .map((k) => ({ t: round3(k.t), x: round4(clamp01(k.x)), y: round4(clamp01(k.y)) }))
    .sort((a, b) => a.t - b.t);
  if (!keys.length) return undefined;
  return {
    keys,
    ...(v.follow === "subject" || v.follow === "interest" ? { follow: v.follow } : {}),
    ...(v.camera === "calm" || v.camera === "responsive" ? { camera: v.camera } : {}),
  };
}
