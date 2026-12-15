// Mask tracking: follow the picture under a grading mask from frame to frame and turn the path
// into mask keys. A patch tracker on small greyscale frames: the patch the mask covers is
// matched in the next frame by normalised cross-correlation (coarse-to-fine, sub-pixel), then
// becomes the template for the frame after. Position only — the mask keeps its size, rotation
// and soft edge. Pure functions; decoding lives in track-run.ts.
import {
  KEY_EPS,
  MAX_MASK_KEYS,
  clampMask,
  maskAt,
  withMaskKey,
  type GradeMask,
  type MaskKey,
} from "./mask";

/** A greyscale frame (Rec.709 luma, 0..255). */
export interface Gray {
  w: number;
  h: number;
  data: Float32Array;
}

/** RGBA bytes → luma. */
export function toGray(rgba: Uint8ClampedArray, w: number, h: number): Gray {
  const data = new Float32Array(w * h);
  for (let i = 0, j = 0; j < data.length; i += 4, j++)
    data[j] = 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!;
  return { w, h, data };
}

/** Where the tracked patch is: centre and size in frame pixels. */
export interface Box {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

/** The axis-aligned box (frame pixels) around a mask on a w×h frame. */
export function maskBox(m: GradeMask, w: number, h: number): Box {
  const a = (m.rotation * Math.PI) / 180;
  const hx = (m.w * w) / 2;
  const hy = (m.h * h) / 2;
  return {
    cx: m.x * w,
    cy: m.y * h,
    w: 2 * (Math.abs(hx * Math.cos(a)) + Math.abs(hy * Math.sin(a))),
    h: 2 * (Math.abs(hx * Math.sin(a)) + Math.abs(hy * Math.cos(a))),
  };
}

/** Patch width (frame pixels) the tracker works best with; sets the tracking resolution. */
export const PATCH_PX = 56;
/** Frame width to decode at so the mask's patch is about PATCH_PX wide. */
export function trackWidth(m: GradeMask, sourceW: number, sourceH: number) {
  const b = maskBox(m, 1, sourceH / sourceW);
  const want = Math.round(PATCH_PX / Math.max(0.02, Math.min(1, b.w)));
  return Math.max(96, Math.min(400, want, sourceW));
}

interface Template {
  xs: Int32Array; // sample offsets from the centre
  ys: Int32Array;
  v: Float32Array; // zero-mean, unit-norm values
}

const at = (g: Gray, x: number, y: number) =>
  g.data[Math.min(g.h - 1, Math.max(0, y)) * g.w + Math.min(g.w - 1, Math.max(0, x))]!;

/** Sample the patch around (cx, cy); null when it has too little detail to follow. */
export function template(g: Gray, b: Box): Template | null {
  const tw = Math.max(8, Math.min(g.w, Math.round(b.w)));
  const th = Math.max(8, Math.min(g.h, Math.round(b.h)));
  const stride = tw * th > 1600 ? 2 : 1;
  const cx = Math.round(b.cx);
  const cy = Math.round(b.cy);
  const xs: number[] = [];
  const ys: number[] = [];
  const v: number[] = [];
  for (let dy = -Math.floor(th / 2); dy < Math.ceil(th / 2); dy += stride)
    for (let dx = -Math.floor(tw / 2); dx < Math.ceil(tw / 2); dx += stride) {
      const x = cx + dx;
      const y = cy + dy;
      if (x < 0 || y < 0 || x >= g.w || y >= g.h) continue; // off the picture
      xs.push(dx);
      ys.push(dy);
      v.push(g.data[y * g.w + x]!);
    }
  if (v.length < 24) return null;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  let norm = 0;
  for (let i = 0; i < v.length; i++) {
    v[i] = v[i]! - mean;
    norm += v[i]! * v[i]!;
  }
  // Nearly flat (sky, a wall): nothing to lock on to.
  if (Math.sqrt(norm / v.length) < 2) return null;
  const k = 1 / Math.sqrt(norm);
  return {
    xs: Int32Array.from(xs),
    ys: Int32Array.from(ys),
    v: Float32Array.from(v, (x) => x * k),
  };
}

/** Normalised cross-correlation of the template with the frame at centre (cx, cy), -1..1. */
function ncc(t: Template, g: Gray, cx: number, cy: number) {
  const n = t.v.length;
  let s = 0;
  let s2 = 0;
  let st = 0;
  for (let i = 0; i < n; i++) {
    const c = at(g, cx + t.xs[i]!, cy + t.ys[i]!);
    s += c;
    s2 += c * c;
    st += t.v[i]! * c; // Σ t = 0, so the frame's mean cancels here
  }
  const varc = s2 - (s * s) / n;
  return varc > 1e-6 ? st / Math.sqrt(varc) : 0;
}

export interface Step {
  cx: number;
  cy: number;
  /** Match quality, -1..1. */
  score: number;
}

/**
 * Find template `t` (taken around the previous centre) in frame `g`, searching `radius` pixels
 * around (px, py): every second position first, then every position around the best, then a
 * parabola through the neighbours for sub-pixel accuracy.
 */
export function findPatch(t: Template, g: Gray, px: number, py: number, radius: number): Step {
  const x0 = Math.round(px);
  const y0 = Math.round(py);
  let best = { x: x0, y: y0, s: -2 };
  for (let dy = -radius; dy <= radius; dy += 2)
    for (let dx = -radius; dx <= radius; dx += 2) {
      const s = ncc(t, g, x0 + dx, y0 + dy);
      if (s > best.s) best = { x: x0 + dx, y: y0 + dy, s };
    }
  const coarse = best;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const s = ncc(t, g, coarse.x + dx, coarse.y + dy);
      if (s > best.s) best = { x: coarse.x + dx, y: coarse.y + dy, s };
    }
  const sub = (a: number, b: number, c: number) => {
    const d = a - 2 * b + c;
    return d < -1e-9 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * d))) : 0;
  };
  const fx = sub(ncc(t, g, best.x - 1, best.y), best.s, ncc(t, g, best.x + 1, best.y));
  const fy = sub(ncc(t, g, best.x, best.y - 1), best.s, ncc(t, g, best.x, best.y + 1));
  return { cx: best.x + fx, cy: best.y + fy, score: best.s };
}

/** Below this match quality the subject is considered lost (occluded, out of shot, a cut). */
export const LOST_SCORE = 0.5;
/** The reference patch is kept while it matches at least this well. */
export const KEEP_SCORE = 0.8;

export interface TrackPoint {
  t: number;
  x: number;
  y: number;
}
export interface Tracker {
  /** Feed the next frame (in tracking order) at source time `t`; false once lost. */
  push(g: Gray, t: number): boolean;
  readonly points: TrackPoint[];
  /** Source time where the subject was lost, if it was. */
  lost: number | null;
}

/**
 * Track from `first` (the frame the mask was placed on, at source time t0) through the frames
 * that follow (forward or backward — the tracker only sees an order). Positions are picture
 * fractions, like the mask's x/y.
 */
export function startTracker(m: GradeMask, first: Gray, t0: number): Tracker {
  const box = maskBox(m, first.w, first.h);
  const t = template(first, box);
  if (!t)
    throw new Error(
      "There isn't enough detail inside the mask to follow. Place it over the subject's texture or edges.",
    );
  // Templates are cut around a rounded centre; their offset to the subject is kept so
  // rounding never accumulates into drift.
  const frac = (c: number) => c - Math.round(c);
  type Ref = { t: Template; ox: number; oy: number };
  const cut = (g: Gray, cx: number, cy: number): Ref | null => {
    const tt = template(g, { ...box, cx, cy });
    return tt && { t: tt, ox: frac(cx), oy: frac(cy) };
  };
  let pos = { cx: box.cx, cy: box.cy };
  let vel = { x: 0, y: 0 };
  // The reference patch is matched frame after frame while it still fits, so small errors
  // don't add up; it's re-cut only when the subject's look has changed. `last` is the
  // previous frame's patch, the fallback for fast changes.
  let ref: Ref = { t, ox: frac(pos.cx), oy: frac(pos.cy) };
  let last: Ref = ref;
  // Allow fast movement: about half the patch per frame beyond the predicted motion.
  const radius = Math.max(6, Math.round(0.5 * Math.max(box.w, box.h)));
  const match = (r: Ref, g: Gray, px: number, py: number) => {
    const s = findPatch(r.t, g, px - r.ox, py - r.oy, radius);
    return { cx: s.cx + r.ox, cy: s.cy + r.oy, score: s.score };
  };
  const tracker: Tracker = {
    points: [{ t: t0, x: m.x, y: m.y }],
    lost: null,
    push(g, time) {
      if (tracker.lost !== null) return false;
      // Predict with the last frame's motion.
      const px = pos.cx + vel.x;
      const py = pos.cy + vel.y;
      let best = match(ref, g, px, py);
      if (best.score < KEEP_SCORE) {
        const alt = match(last, g, px, py);
        if (alt.score > best.score) best = alt;
        if (best.score < LOST_SCORE) {
          tracker.lost = time;
          return false;
        }
        ref = cut(g, best.cx, best.cy) ?? ref; // re-anchor on the new look
      }
      vel = { x: best.cx - pos.cx, y: best.cy - pos.cy };
      pos = { cx: best.cx, cy: best.cy };
      tracker.points.push({ t: time, x: pos.cx / g.w, y: pos.cy / g.h });
      last = cut(g, pos.cx, pos.cy) ?? last;
      return true;
    },
  };
  return tracker;
}

/**
 * Keep only the points needed to redraw the path within `tol` (picture fractions) by straight
 * lines between kept points — Ramer–Douglas–Peucker over (t → x, y). First and last are kept.
 */
export function simplifyPath(points: TrackPoint[], tol: number): TrackPoint[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const A = points[a]!;
    const B = points[b]!;
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const P = points[i]!;
      const f = (P.t - A.t) / (B.t - A.t || 1);
      const d = Math.max(
        Math.abs(A.x + (B.x - A.x) * f - P.x),
        Math.abs(A.y + (B.y - A.y) * f - P.y),
      );
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tol) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * The mask with the tracked path written as keys. Keys already inside the tracked stretch are
 * replaced; keys outside it are kept. Every new key has the mask's size, rotation and soft
 * edge as they were at t0. The path is simplified just enough to fit the key limit.
 */
export function applyTrack(m: GradeMask, t0: number, points: TrackPoint[]): GradeMask {
  if (points.length < 2) return m;
  const lo = Math.min(...points.map((p) => p.t));
  const hi = Math.max(...points.map((p) => p.t));
  const base = maskAt(m, t0);
  const kept = (m.keys ?? []).filter((k) => k.t < lo - KEY_EPS || k.t > hi + KEY_EPS);
  const room = MAX_MASK_KEYS - kept.length;
  if (room < 2)
    throw new Error(`This mask already has ${MAX_MASK_KEYS} keys outside the tracked stretch.`);
  const sorted = [...points].sort((a, b) => a.t - b.t);
  let tol = 0.0015;
  let path = simplifyPath(sorted, tol);
  while (path.length > room) path = simplifyPath(sorted, (tol *= 1.6));
  const keys: MaskKey[] = [
    ...kept,
    ...path.map((p) => ({
      t: p.t,
      x: p.x,
      y: p.y,
      w: base.w,
      h: base.h,
      rotation: base.rotation,
      feather: base.feather,
    })),
  ];
  // Round-trip through the mask helpers to sort, clamp and merge keys.
  const out = clampMask({ ...m, keys });
  return out.keys?.length ? out : withMaskKey(m, t0);
}
