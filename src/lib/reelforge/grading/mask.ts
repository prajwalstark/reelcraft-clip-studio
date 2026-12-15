// Grading masks ("power windows"): limit a clip's wheels and curves to an ellipse or rectangle
// of the picture — a face, the sky — with a soft edge, or invert it to grade everything else.
// The mask lives in the clip's own picture coordinates (0..1 across the uncropped source), so
// it follows the picture when the clip is moved, scaled, rotated, cropped or reframed. The GPU
// shader in gpu.ts implements `maskWeight` exactly.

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
}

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
  return {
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
