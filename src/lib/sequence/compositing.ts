// How a clip is combined with the tracks under it: a blend mode, and a chroma key (green /
// blue screen) that makes one colour transparent.

export type BlendMode =
  | "normal"
  | "multiply"
  | "darken"
  | "color-burn"
  | "screen"
  | "lighten"
  | "add"
  | "color-dodge"
  | "overlay"
  | "soft-light"
  | "hard-light"
  | "difference"
  | "exclusion"
  | "hue"
  | "saturation"
  | "color"
  | "luminosity";

/** Blend modes in the order editors list them, grouped by what they do. */
export const BLENDS: { id: BlendMode; label: string; group: string }[] = [
  { id: "normal", label: "Normal", group: "Normal" },
  { id: "multiply", label: "Multiply", group: "Darken" },
  { id: "darken", label: "Darken", group: "Darken" },
  { id: "color-burn", label: "Colour burn", group: "Darken" },
  { id: "screen", label: "Screen", group: "Lighten" },
  { id: "lighten", label: "Lighten", group: "Lighten" },
  { id: "add", label: "Add (linear dodge)", group: "Lighten" },
  { id: "color-dodge", label: "Colour dodge", group: "Lighten" },
  { id: "overlay", label: "Overlay", group: "Contrast" },
  { id: "soft-light", label: "Soft light", group: "Contrast" },
  { id: "hard-light", label: "Hard light", group: "Contrast" },
  { id: "difference", label: "Difference", group: "Compare" },
  { id: "exclusion", label: "Exclusion", group: "Compare" },
  { id: "hue", label: "Hue", group: "Colour" },
  { id: "saturation", label: "Saturation", group: "Colour" },
  { id: "color", label: "Colour", group: "Colour" },
  { id: "luminosity", label: "Luminosity", group: "Colour" },
];

/** The canvas compositing operation for a blend mode. */
export function compositeOp(mode: BlendMode | undefined): GlobalCompositeOperation {
  if (!mode || mode === "normal") return "source-over";
  if (mode === "add") return "lighter";
  return mode;
}

export const blendLabel = (mode: BlendMode | undefined) =>
  BLENDS.find((b) => b.id === (mode ?? "normal"))!.label;

/** A validated blend mode, or undefined for Normal / anything unknown. */
export function readBlend(value: unknown): BlendMode | undefined {
  return value !== "normal" && BLENDS.some((b) => b.id === value)
    ? (value as BlendMode)
    : undefined;
}

export interface ChromaKey {
  /** The screen colour, "#rrggbb". */
  color: string;
  /** How far from the screen colour is still removed (0…1 of the way to grey). */
  similarity: number;
  /** Width of the soft edge beyond `similarity` (0…1). */
  smoothness: number;
  /** How much of the screen colour's cast to take out of what's kept (0…1). */
  spill: number;
}

export const GREEN_SCREEN = "#00b140";
export const BLUE_SCREEN = "#0047bb";
export const DEFAULT_KEY: ChromaKey = {
  color: GREEN_SCREEN,
  similarity: 0.4,
  smoothness: 0.15,
  spill: 0.5,
};

const HEX = /^#[0-9a-f]{6}$/;
const unit = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** A validated chroma key, or undefined if it's missing or malformed. */
export function readKey(value: unknown): ChromaKey | undefined {
  if (!value || typeof value !== "object") return undefined;
  const k = value as Partial<Record<keyof ChromaKey, unknown>>;
  const color = typeof k.color === "string" ? k.color.toLowerCase() : "";
  if (!HEX.test(color) || ![k.similarity, k.smoothness, k.spill].every(unit)) return undefined;
  return {
    color,
    similarity: clamp01(k.similarity as number),
    smoothness: clamp01(k.smoothness as number),
    spill: clamp01(k.spill as number),
  };
}

/** BT.601 chroma (Cb, Cr) of an RGB colour (in any units). */
function chroma(r: number, g: number, b: number): [number, number] {
  return [-0.168736 * r - 0.331264 * g + 0.5 * b, 0.5 * r - 0.418688 * g - 0.081312 * b];
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Key RGBA pixels in place (straight alpha, as from getImageData). Distance is measured in the
 * chroma plane as a share of the way from the screen colour to grey, so greys, blacks and whites
 * are never removed, however light or dark the screen. Spill suppression takes the screen
 * colour's direction out of the chroma of what's kept, keeping its brightness.
 */
export function keyPixels(data: Uint8ClampedArray, key: ChromaKey) {
  const [kr, kg, kb] = hexToRgb(key.color);
  // Work in 0…255 units throughout, so the loop has no divisions.
  const [kcb, kcr] = chroma(kr, kg, kb);
  // A nearly grey screen colour can't be keyed by chroma; avoid dividing by ~0.
  const kn = Math.max(5, Math.hypot(kcb, kcr));
  const ux = kcb / kn,
    uy = kcr / kn;
  const lo = key.similarity * kn,
    soft = Math.max(1e-3, key.smoothness) * kn,
    hi = lo + soft;
  const lo2 = lo * lo,
    hi2 = hi * hi,
    invSoft = 1 / soft;
  const spill = key.spill;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]!;
    if (a === 0) continue;
    const r = data[i]!,
      g = data[i + 1]!,
      b = data[i + 2]!;
    const cb = -0.168736 * r - 0.331264 * g + 0.5 * b,
      cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
    const dx = cb - kcb,
      dy = cr - kcr,
      d2 = dx * dx + dy * dy;
    if (d2 <= lo2) {
      data[i + 3] = 0;
      continue;
    }
    if (d2 < hi2) {
      // Smoothstep across the soft edge.
      const t = (Math.sqrt(d2) - lo) * invSoft;
      data[i + 3] = a * t * t * (3 - 2 * t) + 0.5;
    }
    if (spill > 0) {
      let p = ux * cb + uy * cr;
      if (p > 0) {
        if (p > kn) p = kn;
        const s = spill * p;
        const ncb = cb - s * ux,
          ncr = cr - s * uy;
        const y = 0.299 * r + 0.587 * g + 0.114 * b;
        data[i] = y + 1.402 * ncr;
        data[i + 1] = y - 0.344136 * ncb - 0.714136 * ncr;
        data[i + 2] = y + 1.772 * ncb;
      }
    }
  }
}
