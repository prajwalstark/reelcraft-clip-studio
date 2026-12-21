import { describe, expect, it } from "vitest";
import {
  AUDIO_PRESETS,
  DEFAULT_COMP,
  DEFAULT_EQ,
  DEFAULT_GATE,
  type AudioFx,
  biquad,
  compressionDb,
  eqStages,
  fxActive,
  processAudioFx,
  readAudioFx,
  responseDb,
} from "./audiofx";
import { mixPacket, mixSignature, RATE } from "./media";
import { addItem, fresh, parseSequence, patchItem, splitItem, type Sequence } from "./model";
import { copyableGroups, pasteAttributes } from "./attributes";
import { sequenceToFcpXml } from "./fcpxml";

const sine = (seconds: number, dbfs: number, hz: number) => {
  const x = new Float32Array(Math.round(seconds * RATE)),
    a = 10 ** (dbfs / 20);
  for (let i = 0; i < x.length; i++) x[i] = a * Math.sin((2 * Math.PI * hz * i) / RATE);
  return x;
};
/** Peak level (dBFS) of samples [from, to) seconds. */
const peakDb = (x: Float32Array, from: number, to: number) => {
  let p = 0;
  for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++)
    p = Math.max(p, Math.abs(x[i]!));
  return 20 * Math.log10(p);
};
const run = (fx: AudioFx, ...ch: Float32Array[]) => {
  processAudioFx(ch, fx, RATE);
  return ch;
};

describe("EQ filters", () => {
  it("cuts and boosts where expected", () => {
    const hp = [biquad("highpass", 100, RATE)];
    expect(responseDb(hp, 100, RATE)).toBeCloseTo(-3.01, 1);
    expect(responseDb(hp, 10, RATE)).toBeLessThan(-39);
    expect(responseDb(hp, 2000, RATE)).toBeCloseTo(0, 1);
    const lp = [biquad("lowpass", 3400, RATE)];
    expect(responseDb(lp, 3400, RATE)).toBeCloseTo(-3.01, 1);
    expect(responseDb(lp, 200, RATE)).toBeCloseTo(0, 1);
    const peak = [biquad("peak", 3000, RATE, { gain: 6, q: 1 })];
    expect(responseDb(peak, 3000, RATE)).toBeCloseTo(6, 2);
    expect(responseDb(peak, 100, RATE)).toBeCloseTo(0, 1);
    const low = [biquad("lowshelf", 100, RATE, { gain: 6 })];
    expect(responseDb(low, 15, RATE)).toBeCloseTo(6, 0);
    expect(responseDb(low, 100, RATE)).toBeCloseTo(3, 1);
    expect(responseDb(low, 5000, RATE)).toBeCloseTo(0, 1);
    const high = [biquad("highshelf", 10000, RATE, { gain: -6 })];
    expect(responseDb(high, 10000, RATE)).toBeCloseTo(-3, 1);
    expect(responseDb(high, 500, RATE)).toBeCloseTo(0, 1);
  });

  it("filters real samples by the same amount", () => {
    const eq = { ...DEFAULT_EQ, lowCut: 200, mid: 6, midFreq: 1000 };
    const [rumble] = run({ eq }, sine(1, -6, 50));
    expect(peakDb(rumble!, 0.5, 1)).toBeCloseTo(-6 + responseDb(eqStages(eq, RATE), 50, RATE), 1);
    const [voice] = run({ eq }, sine(1, -12, 1000));
    expect(peakDb(voice!, 0.5, 1)).toBeCloseTo(-12 + responseDb(eqStages(eq, RATE), 1000, RATE), 1);
    // Both channels get the same treatment.
    const [l, r] = run({ eq }, sine(0.5, -6, 50), sine(0.5, -6, 50));
    expect(Array.from(l!.slice(-10))).toEqual(Array.from(r!.slice(-10)));
  });

  it("skips neutral stages entirely", () => {
    expect(eqStages(DEFAULT_EQ, RATE)).toHaveLength(0);
    expect(eqStages({ ...DEFAULT_EQ, lowCut: 80, high: 2 }, RATE)).toHaveLength(2);
    const x = sine(0.2, -6, 440),
      before = Array.from(x);
    run({ eq: { ...DEFAULT_EQ } }, x);
    expect(Array.from(x)).toEqual(before);
  });
});

describe("dynamics", () => {
  it("has a continuous soft-knee curve", () => {
    const c = { threshold: -20, ratio: 4 };
    expect(compressionDb(-40, c)).toBe(0);
    expect(compressionDb(-23, c)).toBeCloseTo(0, 6);
    expect(compressionDb(-17, c)).toBeCloseTo(-0.75 * 3, 6);
    expect(compressionDb(0, c)).toBeCloseTo(-15, 6);
    // Continuous across the knee edges.
    for (const edge of [-23, -17])
      expect(Math.abs(compressionDb(edge + 1e-6, c) - compressionDb(edge - 1e-6, c))).toBeLessThan(
        1e-4,
      );
    expect(compressionDb(0, { threshold: -20, ratio: 1 })).toBe(0);
  });

  it("compresses a loud passage and leaves a quiet one alone", () => {
    const comp = { threshold: -20, ratio: 4, attack: 5, release: 100, makeup: 0 };
    const x = new Float32Array(RATE * 2);
    x.set(sine(1, -32, 1000));
    x.set(sine(1, -4, 1000), RATE);
    run({ comp }, x);
    expect(peakDb(x, 0.5, 1)).toBeCloseTo(-32, 1);
    // −4 dBFS is 16 dB over: up to 12 dB of reduction at the peaks. The detector follows the
    // waveform, so on a steady tone it settles a little short of that (about 11 dB).
    expect(peakDb(x, 1.6, 2)).toBeGreaterThan(-16.5);
    expect(peakDb(x, 1.6, 2)).toBeLessThan(-14.5);
    // Makeup gain raises everything.
    const y = sine(0.5, -32, 1000);
    run({ comp: { ...comp, makeup: 6 } }, y);
    expect(peakDb(y, 0.25, 0.5)).toBeCloseTo(-26, 1);
  });

  it("gates quiet noise between phrases, after the hold, and reopens", () => {
    const gate = { threshold: -40, reduction: -30, attack: 1, hold: 50, release: 20 };
    const x = new Float32Array(RATE * 3);
    x.set(sine(1, -12, 500));
    x.set(sine(1, -60, 500), RATE); // hiss between phrases
    x.set(sine(1, -12, 500), 2 * RATE);
    run({ gate }, x);
    expect(peakDb(x, 0.2, 1)).toBeCloseTo(-12, 1);
    // Still open during the hold, closed (−30 dB) once released.
    expect(peakDb(x, 1.01, 1.04)).toBeGreaterThan(-61);
    expect(peakDb(x, 1.5, 2)).toBeCloseTo(-90, 0);
    expect(peakDb(x, 2.1, 3)).toBeCloseTo(-12, 1);
  });

  it("keeps stereo image: dynamics are linked across channels", () => {
    const comp = { ...DEFAULT_COMP, threshold: -30, ratio: 8, attack: 1 };
    const [l, r] = run({ comp }, sine(1, -6, 1000), sine(1, -26, 1000));
    // The quiet channel is turned down as much as the loud one.
    expect(peakDb(l!, 0.5, 1) - peakDb(r!, 0.5, 1)).toBeCloseTo(20, 1);
  });
});

describe("settings", () => {
  it("knows when effects change the sound", () => {
    expect(fxActive(undefined)).toBe(false);
    expect(fxActive({ eq: { ...DEFAULT_EQ } })).toBe(false);
    expect(fxActive({ eq: { ...DEFAULT_EQ, mid: 2 } })).toBe(true);
    expect(fxActive({ eq: { ...DEFAULT_EQ, mid: 2 }, bypass: true })).toBe(false);
    expect(fxActive({ comp: { ...DEFAULT_COMP, ratio: 1 } })).toBe(false);
    expect(fxActive({ comp: { ...DEFAULT_COMP, ratio: 1, makeup: 3 } })).toBe(true);
    expect(fxActive({ gate: { ...DEFAULT_GATE, reduction: 0 } })).toBe(false);
    for (const p of AUDIO_PRESETS) expect(fxActive(p.fx)).toBe(true);
  });

  it("validates and clamps stored effects", () => {
    expect(readAudioFx(null)).toBeUndefined();
    expect(readAudioFx({})).toBeUndefined();
    expect(readAudioFx({ eq: { ...DEFAULT_EQ, mid: "loud" } })).toBeUndefined();
    const fx = readAudioFx({
      eq: { ...DEFAULT_EQ, lowCut: 10, highCut: 500, mid: 40, midQ: 0 },
      comp: { ...DEFAULT_COMP, ratio: 100, makeup: -5 },
      gate: { ...DEFAULT_GATE, hold: Number.NaN },
      bypass: "yes",
    })!;
    expect(fx.eq).toMatchObject({ lowCut: 0, highCut: 0, mid: 18, midQ: 0.3 });
    expect(fx.comp).toMatchObject({ ratio: 20, makeup: 0 });
    expect(fx.gate).toBeUndefined();
    expect(fx.bypass).toBeUndefined();
    expect(readAudioFx({ comp: DEFAULT_COMP, bypass: true })!.bypass).toBe(true);
  });
});

function project(): Sequence {
  let s = fresh();
  const asset = (id: string, kind: "video" | "image", hasAudio: boolean) => ({
    id,
    name: `${id}`,
    kind,
    size: 1,
    lastModified: 1,
    duration: 20,
    origin: 0,
    width: 1920,
    height: 1080,
    hasAudio,
    peaks: [],
  });
  s.assets = [asset("cam", "video", true), asset("pic", "image", false)];
  s = addItem(s, "cam", "V1", 0);
  s = patchItem(s, s.items[0]!.id, { frames: 90 });
  s = addItem(s, "cam", "V1", 90);
  s = patchItem(s, s.items[1]!.id, { frames: 90 });
  return addItem(s, "pic", "V2", 0);
}
const VOICE = AUDIO_PRESETS.find((p) => p.id === "voice")!.fx;

describe("clips with audio effects", () => {
  it("are kept only on clips with sound, and survive saving", () => {
    let s = project();
    const [a, , pic] = s.items;
    s = patchItem(s, a!.id, { audioFx: structuredClone(VOICE) });
    expect(s.items[0]!.audioFx).toEqual(VOICE);
    s = patchItem(s, pic!.id, { audioFx: structuredClone(VOICE) });
    expect(s.items[2]!.audioFx).toBeUndefined();
    const saved = JSON.parse(JSON.stringify(s)) as Sequence;
    saved.items[0]!.audioFx!.comp!.ratio = 99;
    saved.items[2]!.audioFx = structuredClone(VOICE);
    const back = parseSequence(saved);
    expect(back.items[0]!.audioFx!.comp!.ratio).toBe(20);
    expect(back.items[2]!.audioFx).toBeUndefined();
    s = patchItem(s, a!.id, { audioFx: undefined });
    expect("audioFx" in s.items[0]!).toBe(false);
  });

  it("stay on both halves of a split", () => {
    let s = project();
    s = patchItem(s, s.items[0]!.id, { audioFx: structuredClone(VOICE) });
    s = splitItem(s, s.items[0]!.id, 45);
    const halves = s.items.filter((c) => c.assetId === "cam" && c.start < 90);
    expect(halves).toHaveLength(2);
    for (const h of halves) expect(h.audioFx).toEqual(VOICE);
  });

  it("paste onto other clips with sound", () => {
    let s = project();
    s = patchItem(s, s.items[0]!.id, { audioFx: structuredClone(VOICE) });
    const copied = { item: s.items[0]!, name: "cam", fps: s.fps };
    expect(copyableGroups(s, s.items[0]!)).toContain("audioFx");
    expect(copyableGroups(s, s.items[2]!)).not.toContain("audioFx");
    const r = pasteAttributes(s, copied, [s.items[1]!.id, s.items[2]!.id], ["audioFx"]);
    expect(r.sequence.items[1]!.audioFx).toEqual(VOICE);
    expect(r.sequence.items[1]!.audioFx).not.toBe(VOICE);
    expect(r.sequence.items[2]!.audioFx).toBeUndefined();
  });

  it("make a loudness measurement stale and are noted in the XML export", () => {
    const s = project(),
      fx = patchItem(s, s.items[0]!.id, { audioFx: structuredClone(VOICE) });
    expect(mixSignature(fx)).not.toBe(mixSignature(s));
    expect(sequenceToFcpXml(s).notes.join(" ")).not.toMatch(/audio effects/);
    expect(sequenceToFcpXml(fx).notes.join(" ")).toMatch(
      /1 clip with audio effects \(EQ, gate or compressor\)/,
    );
  });

  it("gather a clip's sound on its own, at unity gain, for processing", () => {
    let s = fresh();
    s.assets = [
      {
        id: "a",
        name: "a.wav",
        kind: "audio",
        size: 1,
        lastModified: 0,
        duration: 10,
        origin: 0,
        width: 0,
        height: 0,
        hasAudio: true,
        peaks: [],
      },
    ];
    s = addItem(s, "a", "A1", 30); // starts at 1 s
    s = patchItem(s, s.items[0]!.id, { frames: 30, volume: 0.5 });
    const channel = new Float32Array([0.25, 0.25]);
    const packet = {
      timestamp: 0,
      duration: 1,
      buffer: {
        numberOfChannels: 1,
        length: 2,
        sampleRate: 2,
        getChannelData: () => channel,
      } as unknown as AudioBuffer,
    };
    const local = [new Float32Array(RATE), new Float32Array(RATE)];
    mixPacket(local, packet, s, s.items[0]!, 0, { offset: RATE, unity: true });
    expect(local[0]![0]).toBe(0.25);
    expect(local[1]![RATE / 2]).toBe(0.25);
  });
});
