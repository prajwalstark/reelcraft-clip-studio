// Mask tracking: follow the picture under a grading mask from frame to frame and turn the path
// into mask keys. A patch tracker on small greyscale frames: the patch the mask covers is
// matched in the next frame by normalised cross-correlation, moved (and, when asked, scaled
// and turned) until it fits best, sub-pixel. Pure functions; decoding lives in track-run.ts.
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
/**
 * Frame width to decode at so the mask's patch is about PATCH_PX wide — twice that when size
 * or angle is followed (`fine`), so there's room for detail points inside it.
 */
export function trackWidth(m: GradeMask, sourceW: number, sourceH: number, fine = false) {
  const b = maskBox(m, 1, sourceH / sourceW);
  const want = Math.round(((fine ? 2 : 1) * PATCH_PX) / Math.max(0.02, Math.min(1, b.w)));
  return Math.max(96, Math.min(fine ? 640 : 400, want, sourceW));
}

/** A patch: sample offsets from its centre and their zero-mean, unit-norm values. */
interface Template {
  dx: Float32Array;
  dy: Float32Array;
  v: Float32Array;
  /** Pixels between samples. */
  stride: number;
}

/** Bilinear sample, clamped to the frame. */
function sample(g: Gray, x: number, y: number) {
  const cx = Math.min(g.w - 1, Math.max(0, x));
  const cy = Math.min(g.h - 1, Math.max(0, y));
  const xi = Math.min(g.w - 2, Math.floor(cx));
  const yi = Math.min(g.h - 2, Math.floor(cy));
  const fx = cx - xi;
  const fy = cy - yi;
  const d = g.data;
  const i = yi * g.w + xi;
  const top = d[i]! + (d[i + 1]! - d[i]!) * fx;
  const bot = d[i + g.w]! + (d[i + g.w + 1]! - d[i + g.w]!) * fx;
  return top + (bot - top) * fy;
}

/** Samples per patch: bigger patches are sampled more sparsely, so cost stays flat. */
const MAX_SAMPLES = 800;

/** Sample the patch `b` (sub-pixel centre); null when it has too little detail to follow. */
function template(g: Gray, b: Box): Template | null {
  const tw = Math.max(8, Math.min(g.w, b.w));
  const th = Math.max(8, Math.min(g.h, b.h));
  const stride = tw * th > 2 * MAX_SAMPLES ? Math.sqrt((tw * th) / MAX_SAMPLES) : 1;
  const nx = Math.max(2, Math.floor(tw / stride));
  const ny = Math.max(2, Math.floor(th / stride));
  const dx: number[] = [];
  const dy: number[] = [];
  const v: number[] = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const ox = (i - (nx - 1) / 2) * stride;
      const oy = (j - (ny - 1) / 2) * stride;
      const x = b.cx + ox;
      const y = b.cy + oy;
      if (x < 0 || y < 0 || x > g.w - 1 || y > g.h - 1) continue; // off the picture
      dx.push(ox);
      dy.push(oy);
      v.push(sample(g, x, y));
    }
  if (v.length < 24) return null;
  const mean = v.reduce((a, c) => a + c, 0) / v.length;
  let norm = 0;
  for (let i = 0; i < v.length; i++) {
    v[i] = v[i]! - mean;
    norm += v[i]! * v[i]!;
  }
  // Nearly flat (sky, a wall): nothing to lock on to.
  if (Math.sqrt(norm / v.length) < 2) return null;
  const k = 1 / Math.sqrt(norm);
  return {
    dx: Float32Array.from(dx),
    dy: Float32Array.from(dy),
    v: Float32Array.from(v, (x) => x * k),
    stride,
  };
}

/**
 * Normalised cross-correlation (-1..1) of the template with the frame, the template centred at
 * (cx, cy), scaled by `s` and turned by `a` radians (clockwise, as the frame's y points down).
 */
function ncc(t: Template, g: Gray, cx: number, cy: number, s: number, a: number) {
  const ca = s * Math.cos(a);
  const sa = s * Math.sin(a);
  const n = t.v.length;
  let sum = 0;
  let sum2 = 0;
  let st = 0;
  for (let i = 0; i < n; i++) {
    const ox = t.dx[i]!;
    const oy = t.dy[i]!;
    const c = sample(g, cx + ca * ox - sa * oy, cy + sa * ox + ca * oy);
    sum += c;
    sum2 += c * c;
    st += t.v[i]! * c; // Σ t = 0, so the frame's mean cancels here
  }
  const varc = sum2 - (sum * sum) / n;
  return varc > 1e-6 ? st / Math.sqrt(varc) : 0;
}

/** Below this match quality the subject is considered lost (occluded, out of shot, a cut). */
export const LOST_SCORE = 0.5;
/** The reference patch is kept while it matches at least this well. */
export const KEEP_SCORE = 0.8;

/** What the tracker follows besides position. */
export interface TrackFollow {
  /** The subject's size (the mask grows and shrinks with it, keeping its proportions). */
  scale: boolean;
  /** The subject's angle (the mask turns with it). */
  rotate: boolean;
}
export const FOLLOW_POSITION: TrackFollow = { scale: false, rotate: false };

export interface TrackPoint {
  t: number;
  /** Centre, as picture fractions like the mask's x/y. */
  x: number;
  y: number;
  /** Size relative to the mask the run started from (1 = unchanged); absent when not followed. */
  s?: number | undefined;
  /** Degrees turned (clockwise) since the run started; absent when not followed. */
  r?: number | undefined;
}
export interface Tracker {
  /** Feed the next frame (in tracking order) at source time `t`; false once lost. */
  push(g: Gray, t: number): boolean;
  readonly points: TrackPoint[];
  /** Source time where the subject was lost, if it was. */
  lost: number | null;
}

/** Tracker state: centre (frame px), log of the scale and the angle (radians) since the start. */
interface Pose {
  cx: number;
  cy: number;
  ls: number;
  a: number;
}

const clampTo = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/**
 * Polish a match at (x, y) scoring `s`: a parabola through each axis' neighbours, with steps
 * halving from a pixel down to a sixteenth.
 */
function polish(f: (x: number, y: number) => number, x: number, y: number, s: number) {
  let h = 1;
  for (let round = 0; round < 5; round++, h /= 2)
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (const axis of [0, 1]) {
        const at = (d: number) => (axis ? f(x, y + d) : f(x + d, y));
        const fl = at(-h);
        const fh = at(h);
        let off = fl > fh ? -h : h;
        let fc = Math.max(fl, fh);
        const d = fl - 2 * s + fh;
        if (d < -1e-9) {
          const o = clampTo((fl - fh) / (2 * d), -1, 1) * h;
          const fo = at(o);
          if (fo > fc) {
            off = o;
            fc = fo;
          }
        }
        if (fc > s) {
          moved ||= Math.abs(off) > 0.99 * h;
          if (axis) y += off;
          else x += off;
          s = fc;
        }
      }
      if (!moved) break; // another pass only helps when a step ran to its end
    }
  return { x, y, score: s };
}

/**
 * Find template `t` in frame `g`, scaled by `s` and turned by `a`: every position `step`
 * pixels apart within `radius` of (px, py), then polished sub-pixel around the best.
 */
function findPatch(
  t: Template,
  g: Gray,
  px: number,
  py: number,
  radius: number,
  step: number,
  s: number,
  a: number,
) {
  const f = (x: number, y: number) => ncc(t, g, x, y, s, a);
  let best = { x: px, y: py, score: -2 };
  for (let dy = -radius; dy <= radius; dy += step)
    for (let dx = -radius; dx <= radius; dx += step) {
      const sc = f(px + dx, py + dy);
      if (sc > best.score) best = { x: px + dx, y: py + dy, score: sc };
    }
  return polish(f, best.x, best.y, best.score);
}

// ---------- size and angle: a cloud of detail points ----------
// One patch can't measure size and angle reliably when the mask also covers background
// (it does, nearly always): the background doesn't scale or turn with the subject. So small
// detail points inside the mask are followed one by one, and the motion that most of them
// agree on is fitted to them — points on the background disagree and are left out.

/** A detail point: its patch and where it sat relative to the mask centre when picked. */
interface Feature {
  t: Template;
  ox: number;
  oy: number;
}
/** Detail points followed at once. */
const FEATURES = 16;
/** A point counts as agreeing with the fitted motion within this many pixels. */
const INLIER_PX = 0.5;

/** Pick up to FEATURES well-textured, spread-out points inside mask `m` (frame px geometry). */
function pickFeatures(g: Gray, m: GradeMask, cx: number, cy: number): Feature[] {
  const rx = (m.w * g.w) / 2;
  const ry = (m.h * g.h) / 2;
  const r = (m.rotation * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const hp = Math.round(clampTo(Math.min(rx, ry) / 5, 4, 8));
  const reach = Math.max(rx, ry);
  const px = (x: number, y: number) => g.data[y * g.w + x]!;
  const found: { ox: number; oy: number; q: number }[] = [];
  for (let oy = -reach; oy <= reach; oy += hp)
    for (let ox = -reach; ox <= reach; ox += hp) {
      const u = (ox * cos + oy * sin) / rx;
      const v = (-ox * sin + oy * cos) / ry;
      if (
        (m.shape === "ellipse" ? Math.hypot(u, v) : Math.max(Math.abs(u), Math.abs(v))) >
        0.85 - hp / Math.min(rx, ry)
      )
        continue;
      const x0 = Math.round(cx + ox);
      const y0 = Math.round(cy + oy);
      if (x0 - hp < 1 || y0 - hp < 1 || x0 + hp > g.w - 2 || y0 + hp > g.h - 2) continue;
      // Shi–Tomasi: the weaker gradient direction must be strong too (a corner or texture,
      // not a straight edge that slides along itself).
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let y = y0 - hp; y <= y0 + hp; y++)
        for (let x = x0 - hp; x <= x0 + hp; x++) {
          const gx = (px(x + 1, y) - px(x - 1, y)) / 2;
          const gy = (px(x, y + 1) - px(x, y - 1)) / 2;
          sxx += gx * gx;
          syy += gy * gy;
          sxy += gx * gy;
        }
      const n = (2 * hp + 1) ** 2;
      const q = ((sxx + syy) / 2 - Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy)) / n;
      if (q >= 1) found.push({ ox, oy, q });
    }
  found.sort((a, b) => b.q - a.q);
  const out: Feature[] = [];
  for (const f of found) {
    if (out.length >= FEATURES || f.q < 0.05 * found[0]!.q) break;
    if (out.some((o) => Math.hypot(o.ox - f.ox, o.oy - f.oy) < 1.9 * hp)) continue;
    const t = template(g, { cx: cx + f.ox, cy: cy + f.oy, w: 2 * hp + 1, h: 2 * hp + 1 });
    if (t) out.push({ t, ox: f.ox, oy: f.oy });
  }
  return out;
}

/** Scale and angle mapping the points `o` onto `p`, as constrained by `follow`. */
interface Fit {
  s: number;
  a: number;
  tx: number;
  ty: number;
}
type XY = { x: number; y: number };
function fitMotion(o: XY[], p: XY[], follow: TrackFollow, s0: number, a0: number): Fit {
  const n = o.length;
  let ox = 0;
  let oy = 0;
  let px = 0;
  let py = 0;
  for (let i = 0; i < n; i++) {
    ox += o[i]!.x / n;
    oy += o[i]!.y / n;
    px += p[i]!.x / n;
    py += p[i]!.y / n;
  }
  let A = 0;
  let B = 0;
  let N = 0;
  for (let i = 0; i < n; i++) {
    const Ox = o[i]!.x - ox;
    const Oy = o[i]!.y - oy;
    const Px = p[i]!.x - px;
    const Py = p[i]!.y - py;
    A += Ox * Px + Oy * Py;
    B += Ox * Py - Oy * Px;
    N += Ox * Ox + Oy * Oy;
  }
  let s = s0;
  let a = a0;
  if (N > 1e-9) {
    if (follow.rotate) a = Math.atan2(B, A);
    if (follow.scale) s = clampTo((A * Math.cos(a) + B * Math.sin(a)) / N, 0.5, 2);
  }
  const c = s * Math.cos(a);
  const d = s * Math.sin(a);
  return { s, a, tx: px - (c * ox - d * oy), ty: py - (d * ox + c * oy) };
}
const residual = (f: Fit, o: XY, p: XY) => {
  const c = f.s * Math.cos(f.a);
  const d = f.s * Math.sin(f.a);
  return Math.hypot(f.tx + c * o.x - d * o.y - p.x, f.ty + d * o.x + c * o.y - p.y);
};

/**
 * The motion most points agree on: every pair proposes one (RANSAC over all pairs — there
 * are few points), the one most points agree with within INLIER_PX wins, and it's refitted
 * to those points. Null when fewer than three agree.
 */
function robustFit(o: XY[], p: XY[], follow: TrackFollow, s0: number, a0: number) {
  let bestIn: number[] = [];
  let bestErr = Infinity;
  for (let i = 0; i < o.length; i++)
    for (let j = i + 1; j < o.length; j++) {
      if (Math.hypot(o[i]!.x - o[j]!.x, o[i]!.y - o[j]!.y) < 4) continue;
      const f = fitMotion([o[i]!, o[j]!], [p[i]!, p[j]!], follow, s0, a0);
      const ins: number[] = [];
      let err = 0;
      for (let k = 0; k < o.length; k++) {
        const r = residual(f, o[k]!, p[k]!);
        if (r <= INLIER_PX) {
          ins.push(k);
          err += r;
        }
      }
      if (ins.length > bestIn.length || (ins.length === bestIn.length && err < bestErr)) {
        bestIn = ins;
        bestErr = err;
      }
    }
  if (bestIn.length < 3) return null;
  let fit = fitMotion(
    bestIn.map((k) => o[k]!),
    bestIn.map((k) => p[k]!),
    follow,
    s0,
    a0,
  );
  const ins = o.map((_, k) => k).filter((k) => residual(fit, o[k]!, p[k]!) <= INLIER_PX);
  if (ins.length >= 3)
    fit = fitMotion(
      ins.map((k) => o[k]!),
      ins.map((k) => p[k]!),
      follow,
      s0,
      a0,
    );
  return { fit, inliers: Math.max(ins.length, bestIn.length) };
}

/**
 * Track from `first` (the frame the mask was placed on, at source time t0) through the frames
 * that follow (forward or backward — the tracker only sees an order). Position comes from the
 * patch under the mask; with `follow` set, size and angle (and a finer position) come from the
 * detail points inside it.
 */
export function startTracker(
  m: GradeMask,
  first: Gray,
  t0: number,
  follow: TrackFollow = FOLLOW_POSITION,
): Tracker {
  const W = first.w;
  const H = first.h;
  const shapeAt = (p: Pose): GradeMask => ({
    ...m,
    x: p.cx / W,
    y: p.cy / H,
    w: m.w * Math.exp(p.ls),
    h: m.h * Math.exp(p.ls),
    rotation: m.rotation + (p.a * 180) / Math.PI,
  });
  type Ref = { t: Template; pose: Pose };
  const cut = (g: Gray, p: Pose): Ref | null => {
    const tt = template(g, maskBox(shapeAt(p), W, H));
    return tt && { t: tt, pose: p };
  };
  let pose: Pose = { cx: m.x * W, cy: m.y * H, ls: 0, a: 0 };
  const start = cut(first, pose);
  if (!start)
    throw new Error(
      "There isn't enough detail inside the mask to follow. Place it over the subject's texture or edges.",
    );
  const cloud = follow.scale || follow.rotate;
  // Detail points and the pose they were picked at.
  let anchor = pose;
  let feats = cloud ? pickFeatures(first, m, pose.cx, pose.cy) : [];
  let vel: Pose = { cx: 0, cy: 0, ls: 0, a: 0 };
  // The reference patch is matched frame after frame while it still fits, so small errors
  // don't add up; it's re-cut only when the subject's look has changed. `last` is the
  // previous frame's patch, the fallback for fast changes.
  let ref = start;
  let last = start;

  /** Where patch `r` is in frame `g`, given the predicted pose. */
  const match = (r: Ref, g: Gray, pred: Pose) => {
    const b = maskBox(shapeAt(pred), W, H);
    // Allow fast movement: about half the patch per frame beyond the predicted motion.
    const radius = Math.max(6, Math.min(48, Math.round(0.5 * Math.max(b.w, b.h))));
    const s = Math.exp(pred.ls - r.pose.ls);
    // A sparsely sampled (big) patch is smooth at that scale, so the first search can be too.
    const step = Math.max(2, Math.round(r.t.stride));
    return findPatch(r.t, g, pred.cx, pred.cy, radius, step, s, pred.a - r.pose.a);
  };

  /** Size and angle (and position) from the detail points; null when they don't agree. */
  const measure = (g: Gray, cx: number, cy: number, pred: Pose) => {
    if (feats.length < 3) return null;
    const s = Math.exp(pred.ls - anchor.ls);
    const a = pred.a - anchor.a;
    const c = s * Math.cos(a);
    const d = s * Math.sin(a);
    const o: XY[] = [];
    const p: XY[] = [];
    for (const f of feats) {
      const hit = findPatch(f.t, g, cx + c * f.ox - d * f.oy, cy + d * f.ox + c * f.oy, 3, 1, s, a);
      if (hit.score < 0.7) continue;
      o.push({ x: f.ox, y: f.oy });
      p.push(hit);
    }
    const fit = o.length >= 3 ? robustFit(o, p, follow, s, a) : null;
    if (!fit) return null;
    const pose: Pose = {
      cx: fit.fit.tx,
      cy: fit.fit.ty,
      ls: anchor.ls + Math.log(fit.fit.s),
      a: anchor.a + fit.fit.a,
    };
    return { pose, share: fit.inliers / feats.length };
  };

  const point = (t: number, p: Pose): TrackPoint => ({
    t,
    x: p.cx / W,
    y: p.cy / H,
    s: follow.scale ? Math.exp(p.ls) : undefined,
    r: follow.rotate ? (p.a * 180) / Math.PI : undefined,
  });

  const tracker: Tracker = {
    points: [point(t0, pose)],
    lost: null,
    push(g, time) {
      if (tracker.lost !== null) return false;
      // Predict with the last frame's motion.
      const pred: Pose = {
        cx: pose.cx + vel.cx,
        cy: pose.cy + vel.cy,
        ls: pose.ls + vel.ls,
        a: pose.a + vel.a,
      };
      let best = match(ref, g, pred);
      let recut = false;
      if (best.score < KEEP_SCORE) {
        const alt = match(last, g, pred);
        if (alt.score > best.score) best = alt;
        if (best.score < LOST_SCORE) {
          tracker.lost = time;
          return false;
        }
        recut = true;
      }
      let next: Pose = { ...pred, cx: best.x, cy: best.y };
      if (cloud) {
        const got = measure(g, best.x, best.y, pred);
        // Without agreement, size and angle hold.
        next = got ? got.pose : { ...next, ls: pose.ls, a: pose.a };
        // Like the patch, the points are kept as long as most still agree, so small errors
        // don't add up; fresh ones are picked when they don't.
        if (!got || got.share < 0.5) {
          anchor = next;
          feats = pickFeatures(g, shapeAt(next), next.cx, next.cy);
        }
      }
      if (recut) ref = cut(g, next) ?? ref; // re-anchor on the new look
      vel = {
        cx: next.cx - pose.cx,
        cy: next.cy - pose.cy,
        ls: next.ls - pose.ls,
        a: next.a - pose.a,
      };
      pose = next;
      tracker.points.push(point(time, pose));
      last = cut(g, pose) ?? last;
      return true;
    },
  };
  return tracker;
}

/**
 * Keep only the points needed to redraw the path within `tol` (picture fractions) by straight
 * lines between kept points — Ramer–Douglas–Peucker over (t → x, y, size, angle). First and
 * last are kept. `reach` (picture fractions, about half the mask's size) turns size and angle
 * errors into how far the mask's edge would be off.
 */
export function simplifyPath(points: TrackPoint[], tol: number, reach = 0): TrackPoint[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const rad = Math.PI / 180;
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
      const off = (k: "x" | "y" | "s" | "r") => {
        const pa = A[k] ?? 0;
        return Math.abs(pa + ((B[k] ?? 0) - pa) * f - (P[k] ?? 0));
      };
      const d = Math.max(off("x"), off("y"), off("s") * reach, off("r") * rad * reach);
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
 * replaced; keys outside it are kept. New keys take the mask's size and angle at t0, scaled and
 * turned by what was tracked, and its soft edge. The path is simplified just enough to fit
 * the key limit.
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
  const reach = Math.max(base.w, base.h) / 2;
  let tol = 0.0015;
  let path = simplifyPath(sorted, tol, reach);
  while (path.length > room) path = simplifyPath(sorted, (tol *= 1.6), reach);
  const keys: MaskKey[] = [
    ...kept,
    ...path.map((p) => ({
      t: p.t,
      x: p.x,
      y: p.y,
      w: base.w * (p.s ?? 1),
      h: base.h * (p.s ?? 1),
      rotation: base.rotation + (p.r ?? 0),
      feather: base.feather,
    })),
  ];
  // Round-trip through the mask helpers to sort, clamp and merge keys.
  const out = clampMask({ ...m, keys });
  return out.keys?.length ? out : withMaskKey(m, t0);
}
