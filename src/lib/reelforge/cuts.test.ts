import { describe, expect, it } from "vitest";
import { DEFAULT_FRAMING, type Clip } from "./core";
import { cutAt, cutsOf, keptRanges, outputDuration, outputTime, sourceTime } from "./cuts";
import { audioGain, clipSRT, readProject } from "./editing";
import { frameTimes, spliceAudio } from "./fast-export";
import { templateFrame } from "./templates";

const clip = (over: Partial<Clip> = {}): Clip => ({
  id: "c",
  title: "Short",
  start: 10,
  end: 20,
  framing: DEFAULT_FRAMING,
  ...over,
});

describe("cuts", () => {
  it("are clamped to the clip, sorted, merged, and never remove the whole clip", () => {
    const c = clip({
      cuts: [
        [15, 16],
        [9, 11],
        [15.5, 17],
        [18, 18.01],
        [Number.NaN, 3] as unknown as [number, number],
      ],
    });
    expect(cutsOf(c)).toEqual([
      [10, 11],
      [15, 17],
    ]);
    expect(keptRanges(c)).toEqual([
      [11, 15],
      [17, 20],
    ]);
    expect(cutsOf(clip({ cuts: [[10, 20]] }))).toEqual([]);
    expect(cutsOf(clip())).toEqual([]);
  });
  it("map source time to output time and back, with speed", () => {
    const c = clip({ cuts: [[12, 14]], speed: 2 });
    expect(outputDuration(c)).toBe(4); // 8 s kept at 2×
    expect(outputTime(c, 11)).toBe(0.5);
    expect(outputTime(c, 13)).toBe(1); // inside the cut: where it starts
    expect(outputTime(c, 16)).toBe(2);
    expect(sourceTime(c, 0.5)).toBe(11);
    expect(sourceTime(c, 1)).toBe(14); // the first kept moment after the cut
    expect(sourceTime(c, 2)).toBe(16);
    expect(sourceTime(c, 99)).toBe(20);
    for (const t of [10.5, 11.9, 14, 15.25, 19.9])
      expect(sourceTime(c, outputTime(c, t))).toBeCloseTo(t);
    expect(cutAt(c, 13)).toEqual([12, 14]);
    expect(cutAt(c, 14)).toBeNull();
  });
});

describe("everything that turns source time into output time skips the cuts", () => {
  const c = clip({ cuts: [[12, 14]], audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 1 } });
  it("audio fades end at the end of the finished short", () => {
    // Output is 8 s; the fade-out covers its last second (source 19–20).
    expect(audioGain(c, 19.5)).toBeCloseTo(0.5);
    expect(audioGain(c, 18)).toBe(1);
  });
  it("captions in the SRT are retimed, and ones inside a cut are dropped", () => {
    const srt = clipSRT(
      [
        { id: "a", start: 11, end: 12.5, text: "before and into the cut" },
        { id: "b", start: 12.5, end: 13.5, text: "inside the cut" },
        { id: "c", start: 15, end: 16, text: "after" },
      ],
      c,
    );
    expect(srt).toContain("00:00:01,000 --> 00:00:02,000\nbefore and into the cut");
    expect(srt).not.toContain("inside the cut");
    expect(srt).toContain("00:00:03,000 --> 00:00:04,000\nafter");
  });
  it("template animation runs on output time", () => {
    const t = clip({
      cuts: [[12, 18]],
      template: { id: "rhythm", enabled: true } as NonNullable<Clip["template"]>,
    });
    const at12 = templateFrame(t, 12);
    expect(at12).not.toBeNull();
    // Source 12 and 18 are the same output moment (2 s in), so the frame is the same…
    expect(templateFrame(t, 18)).toEqual(at12);
    // …while a different output moment differs.
    expect(templateFrame(t, 11)).not.toEqual(at12);
  });
  it("export frames skip removed stretches", () => {
    const times = frameTimes(clip({ start: 0, end: 2, cuts: [[0.5, 1.5]] }), 4);
    expect(times).toEqual([0, 0.25, 1.5, 1.75]);
  });
  it("export audio keeps only the kept stretches, exactly as long, with soft joins", () => {
    const rate = 1000;
    const tone = new Float32Array(2 * rate).fill(1);
    const [out] = spliceAudio(
      [tone, tone.slice()] as Float32Array<ArrayBuffer>[],
      clip({ start: 0, end: 2, cuts: [[0.5, 1.5]] }),
      rate,
    );
    expect(out!.length).toBe(1000); // 0.5 s + 0.5 s
    expect(out![0]).toBe(1); // the clip's own start isn't faded
    expect(out![499]).toBeLessThan(0.3); // fades out into the join…
    expect(out![500]).toBe(0); // …and back in after it
    expect(out![510]).toBe(1);
    // Without cuts the audio is untouched.
    const same = [tone];
    expect(spliceAudio(same as Float32Array<ArrayBuffer>[], clip({ start: 0, end: 2 }), rate)).toBe(
      same,
    );
  });
  it("projects keep valid cuts and drop broken ones", () => {
    const project = {
      version: 1,
      id: "p",
      name: "P",
      source: {
        name: "v.mp4",
        size: 1,
        type: "video/mp4",
        lastModified: 0,
        duration: 30,
        width: 640,
        height: 360,
      },
      clips: [
        { ...clip({ cuts: [[12, 14]] }) },
        { ...clip({ id: "d", cuts: "nope" as unknown as [number, number][] }) },
      ],
      captions: [],
    };
    const p = readProject(JSON.parse(JSON.stringify(project)));
    expect(p.clips[0]!.cuts).toEqual([[12, 14]]);
    expect("cuts" in p.clips[1]!).toBe(false);
  });
});
