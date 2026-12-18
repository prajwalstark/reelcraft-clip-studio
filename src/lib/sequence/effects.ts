// Per-clip picture effects for Sequence Studio: Gaussian blur, sharpen (unsharp mask) and a
// vignette. Values are 0…1 and keyframeable; sizes are relative to the frame, so the preview and
// an export at any resolution look alike.

/** Blur at 100 %: a Gaussian whose sigma is this share of the frame height. */
export const BLUR_SIGMA = 0.02;
/** Sharpen at 100 % adds this much of the detail (picture minus its blur) back. */
export const SHARPEN_GAIN = 1.5;
/** Vignette at 100 %: black at the picture's corners. */
export const VIGNETTE_INNER = 0.55;

export interface Effects {
  blur?: number | undefined;
  sharpen?: number | undefined;
  vignette?: number | undefined;
}
export const EFFECTS = ["blur", "sharpen", "vignette"] as const;

/** Radii of `n` box blurs that together approximate a Gaussian of `sigma` (Kovesi's method). */
export function boxesForGauss(sigma: number, n = 3): number[] {
  const ideal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(ideal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return Array.from({ length: n }, (_, i) => ((i < m ? wl : wu) - 1) / 2);
}

/** Horizontal box pass (radius `r`), all four channels at once, repeating edge pixels. */
function boxRows(src: Float32Array, out: Float32Array, w: number, h: number, r: number) {
  const scale = 1 / (2 * r + 1),
    last = w - 1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    let s0 = 0,
      s1 = 0,
      s2 = 0,
      s3 = 0;
    for (let i = -r; i <= r; i++) {
      const j = row + (i < 0 ? 0 : i > last ? last : i) * 4;
      s0 += src[j]!;
      s1 += src[j + 1]!;
      s2 += src[j + 2]!;
      s3 += src[j + 3]!;
    }
    for (let x = 0; x < w; x++) {
      const o = row + x * 4;
      out[o] = s0 * scale;
      out[o + 1] = s1 * scale;
      out[o + 2] = s2 * scale;
      out[o + 3] = s3 * scale;
      const ai = x + r + 1,
        si = x - r;
      const a = row + (ai > last ? last : ai) * 4,
        b = row + (si < 0 ? 0 : si) * 4;
      s0 += src[a]! - src[b]!;
      s1 += src[a + 1]! - src[b + 1]!;
      s2 += src[a + 2]! - src[b + 2]!;
      s3 += src[a + 3]! - src[b + 3]!;
    }
  }
}

/** Vertical box pass, sliding a row of column sums down the image (row-order memory access). */
function boxColumns(
  src: Float32Array,
  out: Float32Array,
  sums: Float32Array,
  w: number,
  h: number,
  r: number,
) {
  const scale = 1 / (2 * r + 1),
    last = h - 1,
    n = w * 4;
  sums.fill(0);
  for (let i = -r; i <= r; i++) {
    const row = (i < 0 ? 0 : i > last ? last : i) * n;
    for (let k = 0; k < n; k++) sums[k]! += src[row + k]!;
  }
  for (let y = 0; y < h; y++) {
    const o = y * n;
    const ai = y + r + 1,
      si = y - r;
    const a = (ai > last ? last : ai) * n,
      b = (si < 0 ? 0 : si) * n;
    for (let k = 0; k < n; k++) {
      out[o + k] = sums[k]! * scale;
      sums[k]! += src[a + k]! - src[b + k]!;
    }
  }
}

/**
 * Gaussian blur of straight-alpha RGBA pixels in place, `sigma` in pixels. Colour is blurred
 * premultiplied so transparent areas (titles, keyed screens) don't bleed dark fringes; the picture's
 * edges repeat rather than fade to black.
 */
export function blurPixels(data: Uint8ClampedArray, w: number, h: number, sigma: number) {
  if (!(sigma > 0) || w < 1 || h < 1) return;
  const f = new Float32Array(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]! / 255;
    f[i] = data[i]! * a;
    f[i + 1] = data[i + 1]! * a;
    f[i + 2] = data[i + 2]! * a;
    f[i + 3] = data[i + 3]!;
  }
  const tmp = new Float32Array(data.length),
    sums = new Float32Array(w * 4);
  for (const r of boxesForGauss(sigma)) {
    if (r < 1) continue;
    boxRows(f, tmp, w, h, r);
    boxColumns(tmp, f, sums, w, h, r);
  }
  for (let i = 0; i < data.length; i += 4) {
    const a = f[i + 3]!;
    const k = a > 0 ? 255 / a : 0;
    data[i] = f[i]! * k;
    data[i + 1] = f[i + 1]! * k;
    data[i + 2] = f[i + 2]! * k;
    data[i + 3] = a;
  }
}

/**
 * Unsharp mask at pixel scale: each colour moves away from its 3×3 Gaussian neighbourhood by
 * `amount` × SHARPEN_GAIN. Alpha is unchanged; edges repeat.
 */
export function sharpenPixels(data: Uint8ClampedArray, w: number, h: number, amount: number) {
  const k = amount * SHARPEN_GAIN;
  if (!(k > 0) || w < 2 || h < 2) return;
  const src = data.slice();
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1) * w,
      y1 = y * w,
      y2 = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 1),
        x2 = Math.min(w - 1, x + 1);
      const i = (y1 + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const blur =
          (src[(y0 + x0) * 4 + ch]! +
            2 * src[(y0 + x) * 4 + ch]! +
            src[(y0 + x2) * 4 + ch]! +
            2 * src[(y1 + x0) * 4 + ch]! +
            4 * src[i + ch]! +
            2 * src[(y1 + x2) * 4 + ch]! +
            src[(y2 + x0) * 4 + ch]! +
            2 * src[(y2 + x) * 4 + ch]! +
            src[(y2 + x2) * 4 + ch]!) /
          16;
        data[i + ch] = src[i + ch]! + k * (src[i + ch]! - blur);
      }
    }
  }
}

/**
 * How dark the vignette is at a point, as a share of `amount`: 0 inside an ellipse fitted to the
 * picture (VIGNETTE_INNER of the way to its edges), rising smoothly to 1 at the corners.
 * `u`, `v` are −1…1 across the picture.
 */
export function vignetteAt(u: number, v: number) {
  const d = Math.hypot(u, v);
  const t = Math.min(1, Math.max(0, (d - VIGNETTE_INNER) / (Math.SQRT2 - VIGNETTE_INNER)));
  return t * t * (3 - 2 * t);
}

/** Gradient stops (offset along 0…√2, darkness share) that draw `vignetteAt` on a canvas. */
export function vignetteStops(steps = 8): [number, number][] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const d = VIGNETTE_INNER + ((Math.SQRT2 - VIGNETTE_INNER) * i) / steps;
    return [d / Math.SQRT2, vignetteAt(d, 0)];
  });
}
