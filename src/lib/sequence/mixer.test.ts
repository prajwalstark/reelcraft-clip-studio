import { describe, expect, it } from "vitest";
import { mixPacket, mixSignature, RATE, type MixLevels } from "./media";
import {
  addItem,
  fresh,
  levelAt,
  MAX_FADER,
  MIN_FADER,
  parseSequence,
  patchItem,
  setTrackMix,
  trackGains,
  trackHeard,
  type Sequence,
} from "./model";
import { sequenceToFcpXml } from "./fcpxml";
import { maxPeak, meterAt } from "./mixlevels";

function project(): Sequence {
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
  s = addItem(s, "a", "A1", 0);
  s = patchItem(s, s.items[0]!.id, { frames: 30 });
  return s;
}
const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 3));

describe("track mixer gains", () => {
  it("leave an untouched track at unity", () => {
    expect(trackGains(fresh(), "A1")).toEqual([1, 1]);
  });

  it("pan with a centre-unity constant-power law", () => {
    const s = fresh();
    near(trackGains(setTrackMix(s, "A1", { pan: -1 }), "A1"), [1, 0]);
    near(trackGains(setTrackMix(s, "A1", { pan: 1 }), "A1"), [0, 1]);
    // Half left: the near side stays at unity, the far side drops by ~5.3 dB.
    near(trackGains(setTrackMix(s, "A1", { pan: -0.5 }), "A1"), [
      1,
      Math.SQRT2 * Math.sin(Math.PI / 8),
    ]);
    const [l, r] = trackGains(setTrackMix(s, "A1", { pan: 0.3 }), "A1");
    expect(l < 1 && r === 1).toBe(true);
  });

  it("apply the fader in dB, with the bottom of the fader silent", () => {
    const s = fresh();
    near(trackGains(setTrackMix(s, "A2", { gain: -6 }), "A2"), [0.501, 0.501]);
    near(trackGains(setTrackMix(s, "A2", { gain: 12 }), "A2"), [3.981, 3.981]);
    expect(trackGains(setTrackMix(s, "A2", { gain: MIN_FADER }), "A2")).toEqual([0, 0]);
  });

  it("silence muted tracks, and every unsoloed track while one is soloed", () => {
    let s = fresh();
    s.tracks = s.tracks.map((t) => (t.id === "A3" ? { ...t, muted: true } : t));
    expect(trackHeard(s, "A3")).toBe(false);
    expect(trackGains(s, "A3")).toEqual([0, 0]);
    s = setTrackMix(s, "A1", { solo: true });
    expect(trackHeard(s, "A1")).toBe(true);
    expect(trackHeard(s, "A2")).toBe(false);
    expect(trackHeard(s, "V1")).toBe(false);
    s = setTrackMix(s, "V1", { solo: true });
    expect(trackHeard(s, "V1")).toBe(true);
    // Mute wins over solo.
    s = setTrackMix(s, "A3", { solo: true });
    expect(trackHeard(s, "A3")).toBe(false);
  });

  it("silence the clips' own gain curve on unheard tracks", () => {
    let s = project();
    const c = s.items[0]!;
    expect(levelAt(s, c, true)(10)).toBeGreaterThan(0);
    s = setTrackMix(s, "A2", { solo: true });
    expect(levelAt(s, s.items[0]!, true)(10)).toBe(0);
  });
});

describe("track mixer settings", () => {
  it("are clamped, rounded and left out at their defaults", () => {
    let s = setTrackMix(fresh(), "A1", { gain: 40, pan: -3 });
    expect(s.tracks.find((t) => t.id === "A1")).toMatchObject({ gain: MAX_FADER, pan: -1 });
    s = setTrackMix(s, "A1", { gain: -2.345, pan: 0.123 });
    expect(s.tracks.find((t) => t.id === "A1")).toMatchObject({ gain: -2.3, pan: 0.12 });
    s = setTrackMix(s, "A1", { gain: 0, pan: 0, solo: false });
    const a1 = s.tracks.find((t) => t.id === "A1")!;
    expect("gain" in a1 || "pan" in a1 || "solo" in a1).toBe(false);
  });

  it("are sanitized when a saved sequence is loaded", () => {
    const raw = JSON.parse(JSON.stringify(project())) as Record<string, unknown> & {
      tracks: Record<string, unknown>[];
    };
    raw.tracks[3] = { ...raw.tracks[3], gain: -500, pan: "left", solo: "yes" };
    raw.tracks[4] = { ...raw.tracks[4], gain: 3.04, pan: 0.5, solo: true };
    const r = parseSequence(raw);
    const [a1, a2] = [r.tracks[3]!, r.tracks[4]!];
    expect(a1).toEqual({ id: "A1", locked: false, muted: false, hidden: false, gain: MIN_FADER });
    expect(a2).toMatchObject({ id: "A2", gain: 3, pan: 0.5, solo: true });
  });

  it("make the mix stale when they change", () => {
    const s = project();
    expect(mixSignature(setTrackMix(s, "A1", { gain: -3 }))).not.toBe(mixSignature(s));
    expect(mixSignature(setTrackMix(s, "A1", { pan: 0.2 }))).not.toBe(mixSignature(s));
    expect(mixSignature(setTrackMix(s, "A2", { solo: true }))).not.toBe(mixSignature(s));
    // Soloing the only heard track changes nothing audible.
    const both = setTrackMix(setTrackMix(s, "A1", { solo: true }), "A1", { solo: false });
    expect(mixSignature(both)).toBe(mixSignature(s));
  });

  it("are noted in the XML export, with unheard tracks disabled", () => {
    let s = project();
    expect(sequenceToFcpXml(s).notes.join(" ")).not.toMatch(/Track mixer/);
    s = setTrackMix(s, "V1", { gain: -6, pan: -0.3 });
    s = setTrackMix(s, "A1", { gain: 2.5 });
    const notes = sequenceToFcpXml(s).notes.join(" ");
    expect(notes).toMatch(/Track mixer settings \(V1 -6\.0 dB, pan L30; A1 \+2\.5 dB\)/);
    s = setTrackMix(s, "V1", { solo: true });
    const out = sequenceToFcpXml(s);
    expect(out.notes.join(" ")).toMatch(/Soloed tracks/);
    const doc = new DOMParser().parseFromString(out.xml, "application/xml");
    const enabled = Array.from(doc.querySelectorAll("media > audio > track")).map(
      (t) => t.querySelector(":scope > enabled")?.textContent,
    );
    expect(enabled).toContain("FALSE"); // A1 isn't soloed
  });
});

describe("mixing a clip into its track", () => {
  const packet = (value: number) => {
    const channel = new Float32Array([value, value]);
    return {
      timestamp: 0,
      duration: 1,
      buffer: {
        numberOfChannels: 1,
        length: 2,
        sampleRate: 2,
        getChannelData: () => channel,
      } as unknown as AudioBuffer,
    };
  };

  it("applies the track's fader and balance per channel", () => {
    const s = setTrackMix(project(), "A1", { gain: -6, pan: 1 });
    const out = [new Float32Array(RATE), new Float32Array(RATE)];
    mixPacket(out, packet(0.5), s, s.items[0]!, 0);
    expect(out[0]![RATE / 2]).toBeCloseTo(0, 6);
    expect(out[1]![RATE / 2]).toBeCloseTo(0.5 * 10 ** (-6 / 20), 4);
  });

  it("adds nothing from a track that isn't heard", () => {
    const s = setTrackMix(project(), "A2", { solo: true });
    const out = [new Float32Array(RATE), new Float32Array(RATE)];
    mixPacket(out, packet(0.5), s, s.items[0]!, 0);
    expect(Math.max(...out[0]!, ...out[1]!)).toBe(0);
  });
});

describe("mixing decoded packets", () => {
  it("writes each sample once where float packet times meet", () => {
    // 1024-sample AAC frames: times like 0.064 s land a hair either side of a whole sample.
    const s = project(),
      data = new Float32Array(1024).fill(0.25),
      out = [new Float32Array(RATE), new Float32Array(RATE)];
    let timestamp = 0;
    for (let k = 0; k < 40; k++) {
      const duration = 1024 / RATE;
      mixPacket(
        out,
        {
          timestamp,
          duration,
          buffer: {
            numberOfChannels: 1,
            length: 1024,
            sampleRate: RATE,
            getChannelData: () => data,
          } as unknown as AudioBuffer,
        },
        s,
        s.items[0]!,
        0,
      );
      timestamp += duration;
    }
    const steady = out[0]!.subarray(0, 40 * 1024 - 1);
    expect(Math.max(...steady)).toBeCloseTo(0.25, 6);
    expect(Math.min(...steady)).toBeCloseTo(0.25, 6);
  });
});

describe("mixer meters", () => {
  const levels: MixLevels = {
    step: 0.05,
    tracks: new Map([["A1", [new Float32Array([0.5, 0.25, 0]), new Float32Array([1, 0, 0])]]]),
    output: [new Float32Array([1.2, 0.1, 0]), new Float32Array([0.1, 0.1, 0])],
  };

  it("read the peak in dBFS at a time, held to the mix's length", () => {
    const [l, r] = meterAt(levels, "A1", 0.01)!;
    expect(l).toBeCloseTo(-6.02, 2);
    expect(r).toBe(0);
    expect(meterAt(levels, "A1", 0.06)![1]).toBe(-Infinity);
    expect(meterAt(levels, "A1", 99)).toEqual([-Infinity, -Infinity]);
    expect(meterAt(levels, "A2", 0)).toBeNull();
  });

  it("report the highest peak, over full scale when the output clips", () => {
    expect(maxPeak(levels, "A1")).toBe(0);
    expect(maxPeak(levels, "output")).toBeGreaterThan(1.5);
    expect(maxPeak(levels, "V1")).toBe(-Infinity);
  });
});
