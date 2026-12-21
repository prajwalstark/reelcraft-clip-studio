/**
 * Loudness to ITU-R BS.1770-4 and EBU R128 / Tech 3342: K-weighted momentary (400 ms),
 * short-term (3 s) and gated integrated loudness, loudness range, sample peak and true peak.
 *
 * Measurements run on a whole mix at once (sequences are short), so the gates are exact.
 */

/** LUFS of a K-weighted mean-square energy summed over channels. */
export const lufs = (energy: number) => (energy > 0 ? -0.691 + 10 * Math.log10(energy) : -Infinity);
export const db = (amplitude: number) => (amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity);

type Biquad = { b: [number, number, number]; a: [number, number] };

/**
 * The two K-weighting stages for any sample rate, from their analogue prototypes (a high shelf
 * of about +4 dB above 1.5 kHz, then a ~38 Hz high-pass) by the bilinear transform. At 48 kHz
 * these are the coefficients tabulated in BS.1770.
 */
export function kWeighting(rate: number): [Biquad, Biquad] {
  let f = 1681.974450955533,
    q = 0.7071752369554196;
  let k = Math.tan((Math.PI * f) / rate);
  const vh = 10 ** (3.999843853973347 / 20),
    vb = vh ** 0.4996667741545416;
  let a0 = 1 + k / q + k * k;
  const shelf: Biquad = {
    b: [
      (vh + (vb * k) / q + k * k) / a0,
      (2 * (k * k - vh)) / a0,
      (vh - (vb * k) / q + k * k) / a0,
    ],
    a: [(2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0],
  };
  f = 38.13547087602444;
  q = 0.5003270373238773;
  k = Math.tan((Math.PI * f) / rate);
  a0 = 1 + k / q + k * k;
  const highPass: Biquad = {
    b: [1, -2, 1],
    a: [(2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0],
  };
  return [shelf, highPass];
}

/** Sum of squared K-weighted samples in each 100 ms step, over all channels (weight 1 each). */
function stepEnergies(channels: Float32Array[], rate: number, step: number) {
  const length = channels[0]?.length ?? 0,
    steps = Math.ceil(length / step),
    out = new Float64Array(steps);
  const [s1, s2] = kWeighting(rate);
  for (const x of channels) {
    // Two direct-form-II-transposed biquads in series, in double precision.
    let z1 = 0,
      z2 = 0,
      w1 = 0,
      w2 = 0;
    for (let n = 0; n < length; n++) {
      const v = x[n]!;
      const y = s1.b[0] * v + z1;
      z1 = s1.b[1] * v - s1.a[0] * y + z2;
      z2 = s1.b[2] * v - s1.a[1] * y;
      const u = s2.b[0] * y + w1;
      w1 = s2.b[1] * y - s2.a[0] * u + w2;
      w2 = s2.b[2] * y - s2.a[1] * u;
      out[(n / step) | 0]! += u * u;
    }
  }
  return out;
}

/**
 * Interpolation filter for true peak: a Kaiser-windowed sinc spanning `taps` input samples.
 * Phase p gives the value p/factor of a sample after input n from inputs n+taps/2 … n−taps/2+1
 * (tap j weighs input n + taps/2 − j). Phase 0 is the input itself.
 */
function interpolator(factor: number, taps = 32) {
  const half = taps / 2,
    beta = 8;
  const bessel = (x: number) => {
    let sum = 1,
      term = 1;
    for (let k = 1; k < 40; k++) {
      term *= (x / (2 * k)) ** 2;
      sum += term;
    }
    return sum;
  };
  return Array.from({ length: factor }, (_, p) => {
    const h = new Float64Array(taps);
    for (let j = 0; j < taps; j++) {
      const d = p / factor - half + j,
        sinc = d === 0 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d),
        r = d / half;
      h[j] = sinc * (bessel(beta * Math.sqrt(Math.max(0, 1 - r * r))) / bessel(beta));
    }
    return h;
  });
}

/**
 * True peak (linear) by oversampling to at least 192 kHz. Blocks whose samples, scaled by the
 * filter's worst-case gain, can't beat the highest peak found so far are skipped, so this is
 * exact but only does the work near the loud parts.
 */
export function truePeak(channels: Float32Array[], rate: number) {
  let peak = 0;
  for (const x of channels)
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]!));
  const factor = rate >= 176400 ? 1 : rate >= 88200 ? 2 : 4;
  if (factor === 1 || peak === 0) return peak;
  const phases = interpolator(factor),
    taps = phases[0]!.length;
  const gain = Math.max(...phases.map((h) => h.reduce((s, v) => s + Math.abs(v), 0)));
  // Taps reversed so the inner loop walks forwards: phase p's value after input i is
  // Σ rev[p][j] · x[i − taps/2 + 1 + j].
  const rev = phases.map((h) => Float64Array.from(h).reverse());
  const BLOCK = 512,
    scratch = new Float32Array(BLOCK + 2 * taps);
  for (const x of channels) {
    for (let start = 0; start < x.length; start += BLOCK) {
      const stop = Math.min(x.length, start + BLOCK),
        lo = Math.max(0, start - taps),
        hi = Math.min(x.length, stop + taps);
      let reach = 0;
      for (let i = lo; i < hi; i++) reach = Math.max(reach, Math.abs(x[i]!));
      if (reach * gain <= peak) continue;
      // The block and its neighbours, with silence beyond the ends (as a player reproduces it).
      scratch.fill(0);
      scratch.set(x.subarray(lo, hi), lo - (start - taps));
      for (let i = 0; i < stop - start; i++) {
        const base = i + (taps >> 1) + 1;
        for (let p = 1; p < factor; p++) {
          const h = rev[p]!;
          let acc = 0;
          for (let j = 0; j < taps; j++) acc += h[j]! * scratch[base + j]!;
          if (acc > peak) peak = acc;
          else if (-acc > peak) peak = -acc;
        }
      }
    }
  }
  return peak;
}

export interface Loudness {
  /** Gated integrated loudness, LUFS (−Infinity when everything is gated out or under 400 ms). */
  integrated: number;
  /** Loudness range, LU (NaN when there's less than 3 s, or nothing above the gates). */
  range: number;
  maxMomentary: number;
  maxShortTerm: number;
  /** dBFS / dBTP. */
  samplePeak: number;
  truePeak: number;
  /** Momentary and short-term LUFS every 100 ms (the window ending there; silence before 0). */
  momentary: Float32Array;
  shortTerm: Float32Array;
  /** Seconds per value in `momentary` / `shortTerm`. */
  step: number;
}

const ABSOLUTE_GATE = -70;

/** Mean energy of the values above the gate, as LUFS. */
function gatedMean(energies: number[], gate: number) {
  let sum = 0,
    count = 0;
  for (const e of energies)
    if (lufs(e) > gate) {
      sum += e;
      count++;
    }
  return count ? lufs(sum / count) : -Infinity;
}

export function measureLoudness(
  channels: Float32Array[],
  rate: number,
  { peak = true }: { peak?: boolean } = {},
): Loudness {
  const step = Math.round(rate / 10),
    length = channels[0]?.length ?? 0,
    energy = stepEnergies(channels, rate, step),
    steps = energy.length,
    full = Math.floor(length / step);
  const windowed = (size: number) => {
    const out = new Float32Array(steps),
      mean = new Float64Array(steps);
    let sum = 0;
    for (let i = 0; i < steps; i++) {
      sum += energy[i]!;
      if (i >= size) sum -= energy[i - size]!;
      mean[i] = Math.max(0, sum) / (size * step);
      out[i] = lufs(mean[i]!);
    }
    return { out, mean };
  };
  const m = windowed(4),
    s = windowed(30);
  // Gating blocks: complete 400 ms windows every 100 ms; short-term blocks: complete 3 s windows.
  const blocks: number[] = [],
    terms: number[] = [];
  for (let i = 3; i < full; i++) blocks.push(m.mean[i]!);
  for (let i = 29; i < full; i++) terms.push(s.mean[i]!);
  const relative = gatedMean(blocks, ABSOLUTE_GATE) - 10;
  const integrated = gatedMean(blocks, Math.max(ABSOLUTE_GATE, relative));
  let range = NaN;
  const termGate = gatedMean(terms, ABSOLUTE_GATE) - 20;
  const kept = terms
    .map(lufs)
    .filter((v) => v > ABSOLUTE_GATE && v > termGate)
    .sort((a, b) => a - b);
  if (kept.length) {
    const at = (p: number) => kept[Math.round((kept.length - 1) * p)]!;
    range = at(0.95) - at(0.1);
  }
  let sample = 0;
  for (const x of channels)
    for (let i = 0; i < x.length; i++) sample = Math.max(sample, Math.abs(x[i]!));
  return {
    integrated,
    range,
    maxMomentary: blocks.length ? lufs(Math.max(...blocks)) : -Infinity,
    maxShortTerm: terms.length ? lufs(Math.max(...terms)) : -Infinity,
    samplePeak: db(sample),
    truePeak: peak ? db(truePeak(channels, rate)) : db(sample),
    momentary: m.out,
    shortTerm: s.out,
    step: step / rate,
  };
}

/** Delivery targets: integrated loudness and the true-peak ceiling. */
export const LOUDNESS_TARGETS = [
  {
    id: "streaming",
    label: "Streaming & social (YouTube, Spotify, TikTok)",
    lufs: -14,
    ceiling: -1,
  },
  { id: "apple", label: "Apple Music & podcasts", lufs: -16, ceiling: -1 },
  { id: "ebu", label: "Broadcast, EBU R128", lufs: -23, ceiling: -1 },
  { id: "atsc", label: "Broadcast, ATSC A/85", lufs: -24, ceiling: -2 },
] as const;
export const MAX_OUTPUT_GAIN = 24;

export const validOutputGain = (g: unknown): g is number =>
  typeof g === "number" && Number.isFinite(g) && Math.abs(g) <= MAX_OUTPUT_GAIN;

/**
 * The output gain (dB, to 0.1) that brings a mix measured at 0 dB gain to `target` LUFS, lowered
 * if needed so the true peak stays at or under `ceiling` dBTP. Null for a silent mix.
 */
export function normalizeGain(
  l: Pick<Loudness, "integrated" | "truePeak">,
  target: number,
  ceiling: number,
) {
  if (!Number.isFinite(l.integrated)) return null;
  const wanted = target - l.integrated,
    room = ceiling - l.truePeak;
  let gain = Math.min(wanted, room),
    limit: "peak" | "range" | null = room < wanted ? "peak" : null;
  if (Math.abs(gain) > MAX_OUTPUT_GAIN) {
    gain = Math.sign(gain) * MAX_OUTPUT_GAIN;
    limit = "range";
  }
  // Round towards quieter so the ceiling still holds.
  return { gain: Math.floor(gain * 10 + 1e-9) / 10, limit };
}

/** Linear factor for a gain in dB. */
export const gainFactor = (gainDb: number) => 10 ** (gainDb / 20);

/**
 * `measureLoudness` in a worker, so the page stays responsive; the channels are handed over
 * (transferred) and must not be used afterwards. Without workers (tests), measures in place.
 */
export function measureInWorker(
  channels: Float32Array[],
  rate: number,
  signal: AbortSignal,
  { peak = true }: { peak?: boolean } = {},
): Promise<Loudness> {
  if (typeof Worker === "undefined")
    return Promise.resolve().then(() => {
      signal.throwIfAborted();
      return measureLoudness(channels, rate, { peak });
    });
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./loudness.worker.ts", import.meta.url), { type: "module" });
    const finish = () => {
      worker.terminate();
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      finish();
      reject(new DOMException("Canceled", "AbortError"));
    };
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = (e: MessageEvent<{ ok: boolean; result?: Loudness; message?: string }>) => {
      finish();
      if (e.data.ok) resolve(e.data.result!);
      else reject(new Error(e.data.message || "Loudness measurement failed."));
    };
    worker.onerror = (e) => {
      finish();
      reject(new Error(e.message || "Loudness measurement failed."));
    };
    worker.postMessage(
      { channels, rate, peak },
      channels.map((c) => c.buffer as ArrayBuffer),
    );
  });
}
