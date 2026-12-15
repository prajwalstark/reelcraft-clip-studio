// Grading masks ("power windows"): limit a clip's wheels and curves to an ellipse or rectangle
// of the picture — a face, the sky — with a soft edge, or invert it to grade everything else.
// The mask lives in the clip's own picture coordinates (0..1 across the uncropped source), so
// it follows the picture when the clip is moved, scaled, rotated, cropped or reframed. The GPU
// shader in gpu.ts implements `maskWeight` exactly.

import { EASES, easeShape, type Ease } from "@/lib/sequence/keyframes";

export type MaskShape = "ellipse" | "rect";
export interface GradeMask {
  shape: MaskShape;
  /** Centre, as fractions of the picture's width and height (may sit partly outside). */
  x: number;
  y: number;
  /** Size, as fractions of the picture's width and height. */
  w: number;
  h: number;
  /** Degrees, clockwise. */
  rotation: number;
  /** Soft edge, 0 (hard) … 1 (fades from the centre to twice the size). */
  feather: number;
  /** Grade outside the shape instead of inside. */
  invert: boolean;
  /**
   * Animation: the mask's geometry at moments of the source footage (seconds from the start of
   * the media file), interpolated linearly between them and held before the first and after
   * the last. Tied to the footage, so trimming, splitting, moving or cutting the clip keeps the
   * mask on the subject. When present, the static x…feather fields are ignored.
   */
  keys?: MaskKey[] | undefined;
}

/** The animatable part of a mask. */
export const MASK_GEOMETRY = ["x", "y", "w", "h", "rotation", "feather"] as const;
export type MaskGeometry = Pick<GradeMask, (typeof MASK_GEOMETRY)[number]>;
export interface MaskKey extends MaskGeometry {
  /** Source seconds. */
  t: number;
  /**
   * How the mask moves from this key to the next: steadily (linear, when omitted), easing out
   * of this key and into the next ("smooth"), or holding still until the next key ("hold") —
   * the same choices as Sequence Studio's keyframes.
   */
  ease?: Ease | undefined;
}
export const MAX_MASK_KEYS = 200;
/** Keys closer than this (seconds) are the same key: under half a frame at 60 fps. */
export const KEY_EPS = 1 / 150;
const MAX_KEY_TIME = 24 * 3600;

export const MASK_LIMITS = {
  x: [-0.5, 1.5],
  y: [-0.5, 1.5],
  w: [0.02, 2],
  h: [0.02, 2],
  rotation: [-180, 180],
  feather: [0, 1],
} as const;

export const DEFAULT_MASK: GradeMask = {
  shape: "ellipse",
  x: 0.5,
  y: 0.45,
  w: 0.4,
  h: 0.55,
  rotation: 0,
  feather: 0.35,
  invert: false,
};

const clamp = (v: number, [a, b]: readonly [number, number]) => Math.min(b, Math.max(a, v));
const num = (v: unknown, fallback: number, lim: readonly [number, number]) =>
  typeof v === "number" && Number.isFinite(v) ? clamp(v, lim) : fallback;

/** Normalise untrusted mask data (from a project file); null when absent or malformed. */
export function readMask(x: unknown): GradeMask | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Partial<GradeMask>;
  if (o.shape !== "ellipse" && o.shape !== "rect") return null;
  const L = MASK_LIMITS;
  const keys = readMaskKeys(o.keys);
  return {
    ...(keys ? { keys } : {}),
    shape: o.shape,
    x: num(o.x, DEFAULT_MASK.x, L.x),
    y: num(o.y, DEFAULT_MASK.y, L.y),
    w: num(o.w, DEFAULT_MASK.w, L.w),
    h: num(o.h, DEFAULT_MASK.h, L.h),
    rotation: num(o.rotation, 0, L.rotation),
    feather: num(o.feather, DEFAULT_MASK.feather, L.feather),
    invert: o.invert === true,
  };
}

function geometryOf(x: Partial<MaskGeometry>, fallback: MaskGeometry = DEFAULT_MASK): MaskGeometry {
  const L = MASK_LIMITS;
  return {
    x: num(x.x, fallback.x, L.x),
    y: num(x.y, fallback.y, L.y),
    w: num(x.w, fallback.w, L.w),
    h: num(x.h, fallback.h, L.h),
    rotation: num(x.rotation, fallback.rotation, L.rotation),
    feather: num(x.feather, fallback.feather, L.feather),
  };
}

/** Sorted, de-duplicated (last wins), clamped keys; undefined when there are none. */
function normalizeMaskKeys(keys: readonly Partial<MaskKey>[]): MaskKey[] | undefined {
  const out: MaskKey[] = [];
  for (const k of keys) {
    if (typeof k.t !== "number" || !Number.isFinite(k.t) || Math.abs(k.t) > MAX_KEY_TIME) continue;
    const t = Math.round(Math.max(0, k.t) * 1e4) / 1e4;
    const key: MaskKey = { t, ...geometryOf(k) };
    if (k.ease && k.ease !== "linear" && EASES.some((e) => e.id === k.ease)) key.ease = k.ease;
    const i = out.findIndex((o) => Math.abs(o.t - t) < KEY_EPS);
    if (i >= 0) out[i] = key;
    else out.push(key);
  }
  out.sort((a, b) => a.t - b.t);
  return out.length ? out.slice(0, MAX_MASK_KEYS) : undefined;
}
function readMaskKeys(x: unknown): MaskKey[] | undefined {
  if (!Array.isArray(x)) return undefined;
  return normalizeMaskKeys(
    x
      .slice(0, MAX_MASK_KEYS * 2)
      .filter((k): k is Partial<MaskKey> => !!k && typeof k === "object"),
  );
}

/** Clamp a mask edit into range (UI and on-monitor drags). */
export const clampMask = (m: GradeMask): GradeMask => readMask(m)!;

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * How much of the grade applies at picture point (u, v) (0..1 across the picture), 0..1.
 * `aspect` is the picture's width / height, so circles stay round and rotation is true.
 */
export function maskWeight(m: GradeMask, u: number, v: number, aspect: number): number {
  const a = (m.rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // Into the mask's own frame, in picture-height units.
  const dx = (u - m.x) * aspect;
  const dy = v - m.y;
  const rx = dx * cos + dy * sin;
  const ry = -dx * sin + dy * cos;
  const qx = Math.abs(rx) / Math.max(1e-6, (m.w * aspect) / 2);
  const qy = Math.abs(ry) / Math.max(1e-6, m.h / 2);
  const d = m.shape === "ellipse" ? Math.hypot(qx, qy) : Math.max(qx, qy);
  const w =
    m.feather <= 1e-4
      ? d <= 1
        ? 1
        : 0
      : 1 - smoothstep(Math.max(0, 1 - m.feather), 1 + m.feather, d);
  return m.invert ? 1 - w : w;
}

/** Blend the ungraded and graded colour by the mask weight (the shader's `mix`). */
export const blend = <T extends number[]>(orig: T, graded: T, w: number): T =>
  orig.map((o, i) => o + (graded[i]! - o) * w) as T;

/** Short description for summaries ("Ellipse mask, inverted"). */
export const maskLabel = (m: GradeMask) =>
  `${m.shape === "ellipse" ? "Ellipse" : "Rectangle"} mask${m.invert ? ", inverted" : ""}`;

// ---------- on-monitor editing ----------
/**
 * Where the clip's whole picture sits on the monitor, in the monitor's own units: centre,
 * size and rotation (radians, clockwise).
 */
export interface PictureFrame {
  cx: number;
  cy: number;
  w: number;
  h: number;
  rad: number;
}
export interface Point {
  x: number;
  y: number;
}
export type MaskHandle = "move" | "left" | "right" | "top" | "bottom" | "rotate";

const rot = (x: number, y: number, a: number): Point => ({
  x: x * Math.cos(a) - y * Math.sin(a),
  y: x * Math.sin(a) + y * Math.cos(a),
});

/** Monitor point → picture fractions (u, v). */
export function toPicture(f: PictureFrame, p: Point): Point {
  const d = rot(p.x - f.cx, p.y - f.cy, -f.rad);
  return { x: d.x / f.w + 0.5, y: d.y / f.h + 0.5 };
}
/** Picture fractions → monitor point. */
export function fromPicture(f: PictureFrame, uv: Point): Point {
  const d = rot((uv.x - 0.5) * f.w, (uv.y - 0.5) * f.h, f.rad);
  return { x: f.cx + d.x, y: f.cy + d.y };
}
/** A monitor point in the mask's own frame (monitor units, unrotated, centred on the mask). */
export function toMask(m: GradeMask, f: PictureFrame, p: Point): Point {
  const uv = toPicture(f, p);
  return rot((uv.x - m.x) * f.w, (uv.y - m.y) * f.h, (-m.rotation * Math.PI) / 180);
}

/**
 * The mask after dragging `handle` to monitor point `p`. `start` is the mask and pointer when
 * the drag began (moves are relative, so grabbing off-centre doesn't jump). `snap` rounds
 * rotation to 15°.
 */
export function dragMask(
  handle: MaskHandle,
  start: { mask: GradeMask; at: Point },
  f: PictureFrame,
  p: Point,
  snap = false,
): GradeMask {
  const m = start.mask;
  if (handle === "move") {
    const a = toPicture(f, start.at);
    const b = toPicture(f, p);
    return clampMask({ ...m, x: m.x + b.x - a.x, y: m.y + b.y - a.y });
  }
  if (handle === "rotate") {
    const uv = toPicture(f, p);
    const dx = (uv.x - m.x) * f.w;
    const dy = (uv.y - m.y) * f.h;
    let deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
    deg = snap ? Math.round(deg / 15) * 15 : Math.round(deg * 10) / 10;
    if (deg > 180) deg -= 360;
    return clampMask({ ...m, rotation: deg });
  }
  // Edge handles resize symmetrically about the centre.
  const local = toMask(m, f, p);
  return handle === "left" || handle === "right"
    ? clampMask({ ...m, w: (2 * Math.abs(local.x)) / f.w })
    : clampMask({ ...m, h: (2 * Math.abs(local.y)) / f.h });
}

// ---------- animation ----------
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * The mask at source time `t`, as a plain (unkeyed) mask. Without keys it's the mask itself;
 * with keys and no time (e.g. a still with no clock) it's the first key.
 */
export function maskAt(m: GradeMask, t?: number | null): GradeMask {
  const { keys, ...plain } = m;
  if (!keys?.length) return plain;
  const first = keys[0]!;
  const last = keys[keys.length - 1]!;
  let g: MaskGeometry;
  if (t === undefined || t === null || !Number.isFinite(t) || t <= first.t) g = first;
  else if (t >= last.t) g = last;
  else {
    let i = 0;
    while (keys[i + 1]!.t <= t) i++;
    const a = keys[i]!;
    const b = keys[i + 1]!;
    const f = easeShape(a.ease, (t - a.t) / (b.t - a.t));
    g = {
      x: lerp(a.x, b.x, f),
      y: lerp(a.y, b.y, f),
      w: lerp(a.w, b.w, f),
      h: lerp(a.h, b.h, f),
      rotation: lerp(a.rotation, b.rotation, f),
      feather: lerp(a.feather, b.feather, f),
    };
  }
  return { ...plain, ...geometryOf(g, plain) };
}

export const maskAnimated = (m: GradeMask | undefined | null) => !!m?.keys?.length;
export const maskKeyAt = (m: GradeMask, t: number) =>
  m.keys?.find((k) => Math.abs(k.t - t) < KEY_EPS);

/** Add (or replace) a key at `t` holding the mask's current geometry there, plus `patch`. */
export function withMaskKey(m: GradeMask, t: number, patch: Partial<MaskGeometry> = {}): GradeMask {
  const list = m.keys ?? [];
  if (list.length >= MAX_MASK_KEYS && !maskKeyAt(m, t))
    throw new Error(`Limit: ${MAX_MASK_KEYS} mask keyframes.`);
  // Editing on (or within half a frame of) a key updates that key, at its own time.
  const old = maskKeyAt(m, t);
  const at = old?.t ?? t;
  const here = geometryOf({ ...maskAt(m, at), ...patch });
  return {
    ...m,
    keys: normalizeMaskKeys([
      ...list.filter((k) => k.t !== at),
      { t: at, ...here, ...(old?.ease ? { ease: old.ease } : {}) },
    ]),
  };
}

/** Set how the mask moves from the key at `t` to the next one; no change without a key there. */
export function withMaskEase(m: GradeMask, t: number, ease: Ease): GradeMask {
  const at = maskKeyAt(m, t)?.t;
  if (at === undefined) return m;
  return {
    ...m,
    keys: normalizeMaskKeys(m.keys!.map((k) => (k.t === at ? { ...k, ease } : k))),
  };
}

/** Remove the key at `t`; removing the last key leaves a still mask where it was. */
export function withoutMaskKey(m: GradeMask, t: number): GradeMask {
  const keys = (m.keys ?? []).filter((k) => Math.abs(k.t - t) >= KEY_EPS);
  if (keys.length) return { ...m, keys };
  const { keys: _gone, ...still } = maskAt(m, t);
  return still;
}

/** Stop animating: drop the keys and keep the mask as it is at `t`. */
export const clearMaskAnimation = (m: GradeMask, t?: number | null): GradeMask => maskAt(m, t);

/** Nearest key strictly before (-1) or after (1) `t` within [lo, hi], for navigation. */
export function adjacentMaskKey(
  m: GradeMask,
  t: number,
  dir: -1 | 1,
  lo = -Infinity,
  hi = Infinity,
) {
  const inside = (m.keys ?? []).filter((k) => k.t >= lo - KEY_EPS && k.t <= hi + KEY_EPS);
  return dir < 0
    ? inside.filter((k) => k.t < t - KEY_EPS).at(-1)?.t
    : inside.find((k) => k.t > t + KEY_EPS)?.t;
}

/**
 * Store an edit made to the mask as shown at `t` (sliders, on-monitor drags). An animated mask
 * gets a key at `t` (auto-key); a still mask just changes. Shape and invert are never animated.
 * Returns the stored mask unchanged if it's animated and there's no time to key at.
 */
export function editMaskAt(
  stored: GradeMask,
  t: number | null | undefined,
  edited: GradeMask,
): GradeMask {
  const plain = { shape: edited.shape, invert: edited.invert };
  if (!maskAnimated(stored)) {
    const { keys: _k, ...still } = edited;
    return clampMask(still);
  }
  if (t === null || t === undefined) return { ...stored, ...plain };
  const next = withMaskKey(stored, t, geometryOf(edited));
  return { ...next, ...plain };
}
