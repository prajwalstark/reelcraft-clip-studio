import { describe, expect, it } from "vitest";
import type { Word } from "@/lib/reelforge/autocaption-core";
import { propAt } from "./keyframes";
import { addItem, addTitle, end, fresh, patchItem, type Sequence } from "./model";
import {
  DEFAULT_CUT_OPTIONS,
  applyCuts,
  companionTracks,
  findCuts,
  loudness,
  removedSeconds,
} from "./smartcut";

/** Words from "text@start-end" tokens. */
const W = (...t: string[]): Word[] =>
  t.map((x) => {
    const [text, span] = x.split("@");
    const [s, e] = span!.split("-").map(Number);
    return { text: text!, start: s!, end: e! };
  });
const kinds = (cuts: ReturnType<typeof findCuts>) => cuts.map((c) => c.kind);
const r2 = (n: number) => Math.round(n * 100) / 100;

describe("findCuts", () => {
  it("cuts dead air before, between and after speech, keeping padding around words", () => {
    const cuts = findCuts(W("Hello@0.5-0.9", "world@1.0-1.4", "again@3.0-3.4"), 4);
    expect(cuts.map((c) => [c.kind, r2(c.start), r2(c.end)])).toEqual([
      ["silence", 0, 0.35],
      ["silence", 1.55, 2.85],
      ["silence", 3.55, 4],
    ]);
    // A short pause stays.
    expect(findCuts(W("a@0-0.4", "b@0.8-1.2"), 1.2)).toEqual([]);
  });
  it("only cuts pauses that are actually quiet", () => {
    const rate = 16000;
    const samples = new Float32Array(rate * 4);
    const fill = (a: number, b: number, amp: number) => {
      for (let i = Math.floor(a * rate); i < b * rate; i++) samples[i] = amp * Math.sin(i / 3);
    };
    fill(0.5, 1.4, 0.3); // speech
    fill(3.0, 3.4, 0.3);
    fill(1.8, 2.6, 0.3); // a laugh in the pause
    const words = W("Hello@0.5-0.9", "world@1.0-1.4", "again@3.0-3.4");
    const cuts = findCuts(words, 4, DEFAULT_CUT_OPTIONS, loudness(samples));
    expect(cuts.map((c) => r2(c.start))).toEqual([0, 3.55]); // the noisy pause is kept
  });
  it("cuts fillers and stutters without touching neighbouring words", () => {
    const cuts = findCuts(
      W("So@0-0.3", "um@0.35-0.6", "I@0.7-0.8", "I@0.85-0.95", "think@1.0-1.3"),
      1.3,
    );
    expect(kinds(cuts)).toEqual(["filler", "repeat"]);
    // The filler cut runs on to the stutter cut: only 0.02 s of silence was between them.
    expect([r2(cuts[0]!.start), r2(cuts[0]!.end)]).toEqual([0.31, 0.66]);
    expect([r2(cuts[1]!.start), r2(cuts[1]!.end)]).toEqual([0.66, 0.84]);
    expect(
      findCuts(W("um@0-0.3", "ok@0.4-0.7"), 0.7, { ...DEFAULT_CUT_OPTIONS, fillers: false }),
    ).toEqual([]);
  });
  it("keeps only the last take when a sentence is restarted", () => {
    const words = W(
      "The@0-0.2",
      "best@0.25-0.5",
      "way@0.55-0.8",
      "to@0.85-0.95",
      "start@1.0-1.3",
      "The@2.0-2.2",
      "best@2.25-2.5",
      "way@2.55-2.8",
      "to@2.85-2.95",
      "begin.@3.0-3.3",
    );
    const cuts = findCuts(words, 3.3);
    const retake = cuts.find((c) => c.kind === "retake")!;
    expect(retake.start).toBe(0);
    expect(retake.end).toBeCloseTo(1.925, 5); // up to just before the final take
    expect(retake.text).toBe("The best way to start");
    // The pause inside the bad take isn't listed again.
    expect(kinds(cuts)).toEqual(["retake"]);
    expect(kinds(findCuts(words, 3.3, { ...DEFAULT_CUT_OPTIONS, retakes: false }))).toEqual([
      "silence",
    ]);
  });
  it("joins cuts separated only by a sliver of silence", () => {
    // A long pause right before a restarted sentence: the pause ends `padding` before the
    // retake, which starts `padding / 2` before it — leaving 0.075 s between them.
    const words = W(
      "Hi.@0-0.3",
      "Today@2.5-2.8",
      "I@2.85-2.95",
      "want@3.0-3.3.",
      "Today@4.0-4.3",
      "I@4.35-4.45",
      "want@4.5-4.8",
      "this@4.85-5.1",
    );
    const cuts = findCuts(words, 5.1);
    expect(cuts.map((c) => c.kind)).toEqual(["silence", "retake"]);
    expect(cuts[0]!.end).toBeCloseTo(cuts[1]!.start, 9);
    // …but never across a word.
    const apart = findCuts(W("a@0-0.3", "b@1.2-1.3", "c@2.2-2.5"), 2.5);
    expect(apart.every((c, i) => i === 0 || c.start > apart[i - 1]!.end)).toBe(true);
  });
  it("treats a clip with no speech as one pause", () => {
    expect(findCuts([], 2).map((c) => [c.kind, c.start, c.end])).toEqual([["silence", 0, 2]]);
  });
  it("adds up removed time without double counting", () => {
    expect(
      removedSeconds([
        { start: 0, end: 1 },
        { start: 0.5, end: 2 },
        { start: 3, end: 3.5 },
      ]),
    ).toBe(2.5);
  });
});

function talk(): Sequence {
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
    {
      id: "mic",
      name: "mic.wav",
      kind: "audio",
      size: 1,
      lastModified: 1,
      duration: 20,
      origin: 0,
      width: 0,
      height: 0,
      hasAudio: true,
      peaks: [],
    },
  ];
  s = addItem(s, "cam", "V1", 0);
  s = patchItem(s, s.items[0]!.id, { frames: 300 }); // 10 s
  s = addItem(s, "cam", "V1", 300); // next clip on V1
  s = patchItem(s, s.items[1]!.id, { frames: 90 });
  s = addItem(s, "mic", "A1", 0); // separate mic, recorded together
  s = patchItem(s, s.items[2]!.id, { frames: 300 });
  s = addItem(s, "mic", "A2", 45); // music bed, starts 1.5 s later
  return s;
}

describe("applyCuts", () => {
  it("removes the cut, closes the gap and keeps the rest of the clip in sync with its source", () => {
    let s = talk();
    const cam = s.items[0]!;
    s = patchItem(s, cam.id, { fadeIn: 10, fadeOut: 10 });
    const r = applyCuts(s, cam.id, [{ start: 2, end: 4 }]);
    expect(r.removedFrames).toBe(60);
    expect(r.pieces).toBe(2);
    const v1 = r.sequence.items.filter((c) => c.track === "V1").sort((a, b) => a.start - b.start);
    expect(v1.map((c) => [c.start, c.frames, c.sourceIn, c.fadeIn, c.fadeOut])).toEqual([
      [0, 60, 0, 10, 0],
      [60, 180, 4, 0, 10],
      [240, 90, 0, 0, 0], // the next clip moved up by 2 s
    ]);
  });
  it("cuts tracks recorded alongside the same way, and only those", () => {
    const s = talk();
    const along = companionTracks(s, s.items[0]!);
    expect(along).toEqual([
      { track: "A1", synced: true },
      { track: "A2", synced: false },
    ]);
    const r = applyCuts(s, s.items[0]!.id, [{ start: 2, end: 4 }], ["A1"]);
    const mic = r.sequence.items.filter((c) => c.track === "A1");
    expect(mic.map((c) => [c.start, c.frames, c.sourceIn])).toEqual([
      [0, 60, 0],
      [60, 180, 4],
    ]);
    const music = r.sequence.items.find((c) => c.track === "A2")!;
    expect([music.start, music.frames]).toEqual([45, 600]); // not cut: it isn't recorded with the talk
  });
  it("moves titles with the timeline and drops ones wholly inside a cut", () => {
    let s = talk();
    s = addTitle(s, 70, { track: "V3", title: { text: "Gone" } }); // inside 60–120? no: 5 s long
    s = patchItem(s, s.items.at(-1)!.id, { frames: 30 }); // 70–100: inside the cut
    s = addTitle(s, 150, { track: "V3", title: { text: "Later" } });
    const r = applyCuts(s, s.items[0]!.id, [{ start: 2, end: 4 }]);
    const titles = r.sequence.items.filter((c) => c.title).map((c) => [c.title!.text, c.start]);
    expect(titles).toEqual([["Later", 90]]);
  });
  it("keeps keyframed motion exactly as it was on the kept frames", () => {
    let s = talk();
    const cam = s.items[0]!;
    s = patchItem(s, cam.id, {
      keys: {
        x: [
          { f: 0, v: 0 },
          { f: 300, v: 1 },
        ],
      },
    });
    const before = s.items[0]!;
    const r = applyCuts(s, cam.id, [{ start: 2, end: 4 }]);
    const [a, b] = r.sequence.items.filter((c) => c.track === "V1");
    expect(propAt(a!, "x", 30)).toBeCloseTo(propAt(before, "x", 30));
    expect(propAt(b!, "x", 60 + 30)).toBeCloseTo(propAt(before, "x", 120 + 30));
  });
  it("merges overlapping cuts, ignores tiny ones and refuses a clip-limit overflow", () => {
    const s = talk();
    const id = s.items[0]!.id;
    const r = applyCuts(s, id, [
      { start: 1, end: 2 },
      { start: 1.5, end: 3 },
      { start: 5, end: 5.01 },
    ]);
    expect(r.removedFrames).toBe(60);
    expect(applyCuts(s, id, []).sequence).toBe(s);
    // 100 separate 2-frame cuts: the talk and its mic each become 101 pieces.
    const many = Array.from({ length: 100 }, (_, i) => ({ start: i * 0.1, end: i * 0.1 + 0.06 }));
    expect(() => applyCuts(s, id, many, ["A1"])).toThrow(/limit 200/);
    expect(end(s.items[0]!)).toBe(300);
  });
});
