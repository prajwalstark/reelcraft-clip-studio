import { describe, expect, it } from "vitest";
import { kWeighting, measureInWorker, measureLoudness, normalizeGain, truePeak } from "./loudness";
import { mixSignature } from "./media";
import { addItem, addTitle, fresh, parseSequence, patchItem, type Sequence } from "./model";
import { sequenceToFcpXml } from "./fcpxml";

const RATE = 48000;
/** A sine at `dbfs` peak level for `seconds`, optionally faded in and out over 50 ms. */
function tone(seconds: number, dbfs: number, hz = 1000, rate = RATE, phase = 0, fade = false) {
  const x = new Float32Array(Math.round(seconds * rate)),
    a = 10 ** (dbfs / 20),
    f = rate / 20;
  for (let i = 0; i < x.length; i++)
    x[i] =
      a *
      (fade ? Math.min(1, i / f, (x.length - 1 - i) / f) : 1) *
      Math.sin((2 * Math.PI * hz * i) / rate + phase);
  return x;
}
const join = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, (at += p.length) - p.length);
  return out;
};

describe("K-weighting", () => {
  it("reproduces the BS.1770 coefficients at 48 kHz", () => {
    const [shelf, hp] = kWeighting(48000);
    const close = (a: number[], b: number[]) =>
      a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 10));
    close(shelf.b, [1.53512485958697, -2.69169618940638, 1.19839281085285]);
    close(shelf.a, [-1.69065929318241, 0.73248077421585]);
    close(hp.b, [1, -2, 1]);
    close(hp.a, [-1.99004745483398, 0.99007225036621]);
  });
});

describe("measureLoudness", () => {
  it("reads a stereo 1 kHz tone at −23 dBFS as −23 LUFS (EBU Tech 3341, case 1)", () => {
    const x = tone(20, -23);
    const m = measureLoudness([x, x.slice()], RATE);
    expect(m.integrated).toBeCloseTo(-23, 1);
    expect(m.maxMomentary).toBeCloseTo(-23, 1);
    expect(m.maxShortTerm).toBeCloseTo(-23, 1);
    expect(m.range).toBeCloseTo(0, 1);
    expect(m.samplePeak).toBeCloseTo(-23, 1);
    // Every 100 ms, the window that ends there; the start counts silence before 0.
    expect(m.momentary.length).toBe(200);
    expect(m.momentary[1]).toBeLessThan(-25);
    expect(m.momentary[50]).toBeCloseTo(-23, 1);
    expect(m.step).toBeCloseTo(0.1, 6);
  });

  it("works at other sample rates and for mono", () => {
    const x = tone(10, -20, 997, 44100);
    // One channel of a stereo −20 dBFS tone: 3 dB quieter than both.
    expect(measureLoudness([x], 44100).integrated).toBeCloseTo(-23.0, 1);
    const y = tone(10, -20, 997, 96000);
    expect(measureLoudness([y, y.slice()], 96000).integrated).toBeCloseTo(-20.0, 1);
  });

  it("gates out silence and parts 10 LU below the rest", () => {
    const loud = tone(10, -23),
      quiet = tone(10, -50),
      silence = new Float32Array(RATE * 10);
    const alone = measureLoudness([loud], RATE).integrated;
    expect(alone).toBeCloseTo(-26, 1);
    // The quiet part and the silence are gated out (only the blocks straddling the change count).
    const m = measureLoudness([join(loud, quiet, silence)], RATE);
    expect(Math.abs(m.integrated - alone)).toBeLessThan(0.1);
    // Parts within 10 LU of each other both count, by energy.
    const both = join(tone(10, -23), tone(10, -26));
    expect(measureLoudness([both], RATE).integrated).toBeCloseTo(
      -0.691 + 10 * Math.log10((10 ** ((-26 + 0.691) / 10) + 10 ** ((-29 + 0.691) / 10)) / 2),
      1,
    );
  });

  it("measures loudness range from the short-term distribution", () => {
    const x = join(tone(20, -20), tone(20, -30));
    const m = measureLoudness([x, x.slice()], RATE);
    expect(m.range).toBeGreaterThan(9.5);
    expect(m.range).toBeLessThan(10.5);
  });

  it("reports nothing measurable for silence or under 400 ms", () => {
    const silent = measureLoudness([new Float32Array(RATE * 5)], RATE);
    expect(silent.integrated).toBe(-Infinity);
    expect(silent.samplePeak).toBe(-Infinity);
    expect(Number.isNaN(silent.range)).toBe(true);
    expect(normalizeGain(silent, -14, -1)).toBeNull();
    expect(measureLoudness([tone(0.3, -10)], RATE).integrated).toBe(-Infinity);
    expect(Number.isNaN(measureLoudness([tone(2, -10)], RATE).range)).toBe(true);
  });

  it("finds the true peak between samples", () => {
    // A quarter-rate sine at 45° only ever samples at 0.707 of its real peak.
    const x = tone(1, 0, RATE / 4, RATE, Math.PI / 4, true);
    const m = measureLoudness([x], RATE);
    expect(m.samplePeak).toBeCloseTo(-3.01, 1);
    expect(m.truePeak).toBeGreaterThan(-0.1);
    expect(m.truePeak).toBeLessThan(0.05);
    // Within 0.1 dB across the band, whatever the phase.
    for (const hz of [100, 3000, 9000, 15000, 19000, 20000])
      for (const phase of [0.1, 0.8, 1.3]) {
        const peak = 20 * Math.log10(truePeak([tone(0.5, -6, hz, RATE, phase, true)], RATE));
        expect(Math.abs(peak + 6)).toBeLessThan(0.1);
      }
    // Low-passed content can't peak above its samples by much; the fast path agrees.
    const low = tone(2, -1, 200);
    expect(20 * Math.log10(truePeak([low], RATE))).toBeCloseTo(-1, 2);
    expect(measureLoudness([low], RATE, { peak: false }).truePeak).toBeCloseTo(-1, 2);
  });

  it("measures the same without workers (tests) through measureInWorker", async () => {
    const x = tone(3, -18);
    const m = await measureInWorker([x], RATE, new AbortController().signal);
    expect(m.integrated).toBeCloseTo(-21, 1);
    const c = new AbortController();
    c.abort();
    await expect(measureInWorker([tone(1, -18)], RATE, c.signal)).rejects.toThrow();
  });
});

describe("normalizeGain", () => {
  it("reaches the target when the peaks allow it", () => {
    expect(normalizeGain({ integrated: -20, truePeak: -10 }, -14, -1)).toEqual({
      gain: 6,
      limit: null,
    });
    expect(normalizeGain({ integrated: -9.2, truePeak: 0.5 }, -14, -1)).toEqual({
      gain: -4.8,
      limit: null,
    });
  });
  it("stops at the true-peak ceiling, rounding towards quieter", () => {
    expect(normalizeGain({ integrated: -20, truePeak: -3 }, -14, -1)).toEqual({
      gain: 2,
      limit: "peak",
    });
    expect(normalizeGain({ integrated: -20, truePeak: -2.25 }, -14, -1)!.gain).toBe(1.2);
  });
  it("keeps within ±24 dB", () => {
    expect(normalizeGain({ integrated: -60, truePeak: -50 }, -14, -1)).toEqual({
      gain: 24,
      limit: "range",
    });
  });
});

function project(): Sequence {
  let s = fresh();
  s.assets = [
    {
      id: "cam",
      name: "cam.mp4",
      kind: "video",
      size: 1,
      lastModified: 1,
      duration: 20,
      origin: 0,
      width: 1920,
      height: 1080,
      hasAudio: true,
      peaks: [],
    },
  ];
  s = addItem(s, "cam", "V1", 0);
  return patchItem(s, s.items[0]!.id, { frames: 90 });
}

describe("output gain", () => {
  it("is saved, clamped and validated with the sequence", () => {
    const s = { ...project(), outputGain: 3.5 };
    const back = (g: unknown) =>
      parseSequence(JSON.parse(JSON.stringify({ ...s, outputGain: g }))).outputGain;
    expect(back(3.5)).toBe(3.5);
    expect(back(-40)).toBe(-24);
    expect(back(40)).toBe(24);
    expect(back(0)).toBeUndefined();
    expect(back("6")).toBeUndefined();
    expect(back(null)).toBeUndefined();
  });

  it("is listed in the Premiere/Resolve XML notes", () => {
    const s = project();
    expect(sequenceToFcpXml(s).notes.join(" ")).not.toMatch(/Output gain/);
    expect(sequenceToFcpXml({ ...s, outputGain: -2.5 }).notes.join(" ")).toMatch(
      /Output gain of -2\.5 dB/,
    );
  });

  it("doesn't make a measurement stale, but changes to the sound do", () => {
    const s = project(),
      id = s.items[0]!.id,
      base = mixSignature(s);
    expect(mixSignature({ ...s, outputGain: 4 })).toBe(base);
    expect(mixSignature(patchItem(s, id, { opacity: 0.5 }))).toBe(base);
    expect(mixSignature(patchItem(s, id, { volume: 0.5 }))).not.toBe(base);
    expect(mixSignature(patchItem(s, id, { fadeIn: 10 }))).not.toBe(base);
    expect(
      mixSignature({ ...s, tracks: s.tracks.map((t) => ({ ...t, muted: t.id === "V1" })) }),
    ).not.toBe(base);
    // A title past the end lengthens the mix (silence), which changes the timing.
    expect(mixSignature(addTitle(s, 120, { track: "V2" }))).not.toBe(base);
  });
});
