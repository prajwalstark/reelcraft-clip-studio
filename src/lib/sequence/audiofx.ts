/**
 * Per-clip audio effects for Sequence Studio: a channel strip of EQ (low cut, low shelf, a
 * parametric mid band, high shelf, high cut), a noise gate and a compressor, in that order.
 * They run on the clip's own sound before its volume, fades and crossfades, in the shared mix,
 * so preview and export match. Dynamics are stereo-linked.
 */

export interface AudioEq {
  /** High-pass (12 dB/octave) corner in Hz; 0 = off. */
  lowCut: number;
  /** Shelf gains in dB at LOW_SHELF / HIGH_SHELF Hz. */
  low: number;
  high: number;
  /** Peaking band. */
  mid: number;
  midFreq: number;
  midQ: number;
  /** Low-pass (12 dB/octave) corner in Hz; 0 = off. */
  highCut: number;
}
export interface Gate {
  /** Opens above this level (dBFS); closes 3 dB below it once `hold` has passed. */
  threshold: number;
  /** Gain when closed, dB (≤ 0). */
  reduction: number;
  attack: number;
  hold: number;
  release: number;
}
export interface Compressor {
  threshold: number;
  ratio: number;
  /** ms */
  attack: number;
  release: number;
  /** dB added after compression. */
  makeup: number;
}
export interface AudioFx {
  eq?: AudioEq | undefined;
  gate?: Gate | undefined;
  comp?: Compressor | undefined;
  /** Keep the settings but hear the clip without them. */
  bypass?: boolean | undefined;
}

export const LOW_SHELF = 100;
export const HIGH_SHELF = 10000;
export const KNEE = 6;

type Range = readonly [min: number, max: number];
export const EQ_RANGE: Record<keyof AudioEq, Range> = {
  lowCut: [0, 500],
  low: [-18, 18],
  high: [-18, 18],
  mid: [-18, 18],
  midFreq: [100, 10000],
  midQ: [0.3, 8],
  highCut: [0, 20000],
};
export const GATE_RANGE: Record<keyof Gate, Range> = {
  threshold: [-90, 0],
  reduction: [-90, 0],
  attack: [0.1, 50],
  hold: [0, 500],
  release: [5, 2000],
};
export const COMP_RANGE: Record<keyof Compressor, Range> = {
  threshold: [-60, 0],
  ratio: [1, 20],
  attack: [0.1, 200],
  release: [10, 2000],
  makeup: [0, 24],
};

export const DEFAULT_EQ: AudioEq = {
  lowCut: 0,
  low: 0,
  high: 0,
  mid: 0,
  midFreq: 1000,
  midQ: 1,
  highCut: 0,
};
export const DEFAULT_GATE: Gate = {
  threshold: -50,
  reduction: -30,
  attack: 1,
  hold: 50,
  release: 200,
};
export const DEFAULT_COMP: Compressor = {
  threshold: -20,
  ratio: 3,
  attack: 10,
  release: 150,
  makeup: 0,
};

export const AUDIO_PRESETS: { id: string; label: string; fx: AudioFx }[] = [
  {
    id: "voice",
    label: "Voice clarity",
    fx: {
      eq: { ...DEFAULT_EQ, lowCut: 80, low: -2, mid: 3, midFreq: 3000, high: 2 },
      comp: { threshold: -24, ratio: 3, attack: 10, release: 120, makeup: 4 },
    },
  },
  {
    id: "podcast",
    label: "Podcast voice",
    fx: {
      eq: { ...DEFAULT_EQ, lowCut: 90, mid: -2, midFreq: 300, midQ: 1.2, high: 2.5 },
      gate: { ...DEFAULT_GATE, threshold: -55, reduction: -20 },
      comp: { threshold: -22, ratio: 4, attack: 5, release: 100, makeup: 5 },
    },
  },
  { id: "rumble", label: "Reduce rumble", fx: { eq: { ...DEFAULT_EQ, lowCut: 100 } } },
  {
    id: "phone",
    label: "Telephone",
    fx: {
      eq: { ...DEFAULT_EQ, lowCut: 300, highCut: 3400, mid: 6, midFreq: 1500, midQ: 0.8 },
      comp: { ...DEFAULT_COMP, threshold: -20, ratio: 4 },
    },
  },
  {
    id: "music",
    label: "Music bed under voice",
    fx: { eq: { ...DEFAULT_EQ, mid: -4, midFreq: 2500, midQ: 0.7 } },
  },
];

const clamp = (v: number, [lo, hi]: Range) => Math.min(hi, Math.max(lo, v));

function readGroup<T extends object>(x: unknown, range: Record<keyof T, Range>): T | undefined {
  if (!x || typeof x !== "object") return undefined;
  const out: Record<string, number> = {};
  for (const k of Object.keys(range) as (keyof T & string)[]) {
    const v = (x as Record<string, unknown>)[k];
    if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
    out[k] = clamp(v, range[k]);
  }
  return out as T;
}

/** Validated effects (out-of-range values clamped; a malformed module dropped); undefined if none. */
export function readAudioFx(x: unknown): AudioFx | undefined {
  if (!x || typeof x !== "object") return undefined;
  const r = x as { eq?: unknown; gate?: unknown; comp?: unknown; bypass?: unknown };
  const fx: AudioFx = {};
  const eq = readGroup<AudioEq>(r.eq, EQ_RANGE);
  if (eq) {
    // Cut-offs below their useful range count as off.
    if (eq.lowCut < 20) eq.lowCut = 0;
    if (eq.highCut < 1000) eq.highCut = 0;
    fx.eq = eq;
  }
  const gate = readGroup<Gate>(r.gate, GATE_RANGE);
  if (gate) fx.gate = gate;
  const comp = readGroup<Compressor>(r.comp, COMP_RANGE);
  if (comp) fx.comp = comp;
  if (!fx.eq && !fx.gate && !fx.comp) return undefined;
  if (r.bypass === true) fx.bypass = true;
  return fx;
}

/** Whether the effects change the sound at all. */
export function fxActive(fx: AudioFx | undefined): fx is AudioFx {
  if (!fx || fx.bypass) return false;
  const eq = fx.eq;
  const eqOn = !!eq && (eq.lowCut > 0 || eq.highCut > 0 || !!eq.low || !!eq.mid || !!eq.high);
  const gateOn = !!fx.gate && fx.gate.reduction < 0;
  const compOn = !!fx.comp && (fx.comp.ratio > 1 || fx.comp.makeup > 0);
  return eqOn || gateOn || compOn;
}

/** Biquad coefficients, normalized (a0 = 1): b0, b1, b2, a1, a2. */
export type Coeffs = [number, number, number, number, number];

/** RBJ audio-EQ-cookbook filters. */
export function biquad(
  kind: "highpass" | "lowpass" | "lowshelf" | "highshelf" | "peak",
  freq: number,
  rate: number,
  { q = Math.SQRT1_2, gain = 0 }: { q?: number; gain?: number } = {},
): Coeffs {
  const w = (2 * Math.PI * Math.min(freq, rate * 0.49)) / rate,
    cos = Math.cos(w),
    sin = Math.sin(w),
    A = 10 ** (gain / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (kind === "highpass" || kind === "lowpass") {
    const alpha = sin / (2 * q);
    if (kind === "highpass") {
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
    } else {
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
    }
    b2 = b0;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (kind === "peak") {
    const alpha = sin / (2 * q);
    b0 = 1 + alpha * A;
    b1 = -2 * cos;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cos;
    a2 = 1 - alpha / A;
  } else {
    // Shelves with slope S = 1.
    const alpha = (sin / 2) * Math.SQRT2,
      root = 2 * Math.sqrt(A) * alpha,
      s = kind === "lowshelf" ? 1 : -1;
    b0 = A * (A + 1 - s * (A - 1) * cos + root);
    b1 = s * 2 * A * (A - 1 - s * (A + 1) * cos);
    b2 = A * (A + 1 - s * (A - 1) * cos - root);
    a0 = A + 1 + s * (A - 1) * cos + root;
    a1 = -s * 2 * (A - 1 + s * (A + 1) * cos);
    a2 = A + 1 + s * (A - 1) * cos - root;
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

/** The EQ's active stages, in order. */
export function eqStages(eq: AudioEq, rate: number): Coeffs[] {
  const out: Coeffs[] = [];
  if (eq.lowCut > 0) out.push(biquad("highpass", eq.lowCut, rate));
  if (eq.low) out.push(biquad("lowshelf", LOW_SHELF, rate, { gain: eq.low }));
  if (eq.mid) out.push(biquad("peak", eq.midFreq, rate, { gain: eq.mid, q: eq.midQ }));
  if (eq.high) out.push(biquad("highshelf", HIGH_SHELF, rate, { gain: eq.high }));
  if (eq.highCut > 0) out.push(biquad("lowpass", eq.highCut, rate));
  return out;
}

/** Magnitude response (dB) of a chain of stages at `freq` Hz. */
export function responseDb(stages: Coeffs[], freq: number, rate: number) {
  const w = (2 * Math.PI * freq) / rate;
  let db = 0;
  for (const [b0, b1, b2, a1, a2] of stages) {
    const re = (c0: number, c1: number, c2: number) => c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w),
      im = (c1: number, c2: number) => -(c1 * Math.sin(w) + c2 * Math.sin(2 * w));
    const num = Math.hypot(re(b0, b1, b2), im(b1, b2)),
      den = Math.hypot(re(1, a1, a2), im(a1, a2));
    db += 20 * Math.log10(num / den);
  }
  return db;
}

function filter(x: Float32Array, [b0, b1, b2, a1, a2]: Coeffs) {
  let z1 = 0,
    z2 = 0;
  for (let n = 0; n < x.length; n++) {
    const v = x[n]!,
      y = b0 * v + z1;
    z1 = b1 * v - a1 * y + z2;
    z2 = b2 * v - a2 * y;
    x[n] = y;
  }
}

const toDb = (v: number) => (v > 1e-6 ? 20 * Math.log10(v) : -120);
const coeff = (ms: number, rate: number) => Math.exp(-1 / ((ms / 1000) * rate));

/** Static compression curve (gain change in dB, ≤ 0) for an input level in dBFS, 6 dB soft knee. */
export function compressionDb(level: number, c: Pick<Compressor, "threshold" | "ratio">) {
  const over = level - c.threshold,
    slope = 1 / c.ratio - 1;
  if (2 * over < -KNEE) return 0;
  if (2 * Math.abs(over) <= KNEE) return (slope * (over + KNEE / 2) ** 2) / (2 * KNEE);
  return slope * over;
}

function compress(ch: Float32Array[], c: Compressor, rate: number) {
  const a = coeff(c.attack, rate),
    r = coeff(c.release, rate),
    length = ch[0]!.length;
  let g = 0;
  for (let n = 0; n < length; n++) {
    let peak = 0;
    for (const x of ch) peak = Math.max(peak, Math.abs(x[n]!));
    const target = compressionDb(toDb(peak), c);
    g = target < g ? a * g + (1 - a) * target : r * g + (1 - r) * target;
    const gain = 10 ** ((g + c.makeup) / 20);
    for (const x of ch) x[n]! *= gain;
  }
}

function gate(ch: Float32Array[], gt: Gate, rate: number) {
  const a = coeff(gt.attack, rate),
    r = coeff(gt.release, rate),
    // The level detector falls with a 10 ms time constant (rises instantly).
    fall = coeff(10, rate),
    holdSamples = Math.round((gt.hold / 1000) * rate),
    closed = 10 ** (gt.reduction / 20),
    open = 10 ** (gt.threshold / 20),
    shut = 10 ** ((gt.threshold - 3) / 20),
    length = ch[0]!.length;
  let env = 0,
    isOpen = false,
    held = 0,
    g = closed;
  for (let n = 0; n < length; n++) {
    let peak = 0;
    for (const x of ch) peak = Math.max(peak, Math.abs(x[n]!));
    env = peak > env ? peak : env * fall;
    if (env > open || (isOpen && env > shut)) {
      isOpen = true;
      held = holdSamples;
    } else if (held > 0) held--;
    else isOpen = false;
    const target = isOpen ? 1 : closed;
    g = target > g ? a * g + (1 - a) * target : r * g + (1 - r) * target;
    for (const x of ch) x[n]! *= g;
  }
}

/** Apply the effects to a clip's channels in place (EQ → gate → compressor). */
export function processAudioFx(ch: Float32Array[], fx: AudioFx, rate: number) {
  if (!fxActive(fx) || !ch.length || !ch[0]!.length) return;
  if (fx.eq) {
    const stages = eqStages(fx.eq, rate);
    for (const x of ch) for (const s of stages) filter(x, s);
  }
  if (fx.gate && fx.gate.reduction < 0) gate(ch, fx.gate, rate);
  if (fx.comp && (fx.comp.ratio > 1 || fx.comp.makeup > 0)) compress(ch, fx.comp, rate);
}

/** A short summary for lists and notes, e.g. "EQ, compressor". */
export function fxSummary(fx: AudioFx | undefined) {
  if (!fx) return "";
  return [fx.eq && "EQ", fx.gate && "gate", fx.comp && "compressor"].filter(Boolean).join(", ");
}
