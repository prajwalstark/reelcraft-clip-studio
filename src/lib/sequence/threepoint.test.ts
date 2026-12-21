import { describe, expect, it } from "vitest";
import {
  addItem,
  changeFps,
  end,
  fresh,
  parseSequence,
  patchItem,
  type Asset,
  type Sequence,
  type TrackId,
} from "./model";
import {
  extractRange,
  insertEdit,
  liftRange,
  markClip,
  overwriteEdit,
  planEdit,
  setSequenceMarks,
  setSourceMarks,
  setTarget,
} from "./threepoint";

const asset = (id: string, kind: Asset["kind"], duration: number): Asset => ({
  id,
  name: `${id}.${kind === "audio" ? "wav" : kind === "image" ? "png" : "mp4"}`,
  kind,
  size: 1,
  lastModified: 0,
  duration,
  origin: 0,
  width: kind === "audio" ? 0 : 1920,
  height: kind === "audio" ? 0 : 1080,
  hasAudio: kind !== "image",
  peaks: [],
});

/** 30 fps. V1: A [0, 300) · B [300, 600), both from the start of `v` (20 s). A1: music [0, 900). */
function project() {
  let s = fresh();
  s.assets = [asset("v", "video", 20), asset("m", "audio", 30), asset("p", "image", 5)];
  const place = (id: string, track: TrackId, start: number, frames: number) => {
    s = addItem(s, id, track, start);
    s = patchItem(s, s.items.at(-1)!.id, { start, frames });
    return s.items.at(-1)!.id;
  };
  const ids = {
    a: place("v", "V1", 0, 300),
    b: place("v", "V1", 300, 300),
    music: place("m", "A1", 0, 900),
  };
  return { s, ids };
}
const track = (s: Sequence, t: TrackId) =>
  s.items
    .filter((c) => c.track === t)
    .sort((a, b) => a.start - b.start)
    .map((c) => [c.start, c.frames, Math.round(c.sourceIn * s.fps)]);
const marks = (s: Sequence, id: string, markIn?: number, markOut?: number) =>
  setSourceMarks(s, id, { markIn: markIn ?? null, markOut: markOut ?? null });

describe("planning a three-point edit", () => {
  it("uses the whole source at the playhead when nothing is marked", () => {
    const { s } = project();
    expect(planEdit(s, "v", 123)).toMatchObject({
      track: "V1",
      start: 123,
      frames: 600,
      sourceIn: 0,
    });
    expect(planEdit(s, "m", 0)).toMatchObject({ track: "A1", frames: 900 });
    expect(planEdit(s, "p", 10)).toMatchObject({ track: "V1", start: 10, frames: 150 });
  });

  it("source In and Out plus the playhead or timeline In", () => {
    const { s } = project();
    const m = marks(s, "v", 2, 4);
    expect(planEdit(m, "v", 100)).toMatchObject({ start: 100, frames: 60, sourceIn: 2 });
    expect(planEdit(setSequenceMarks(m, { markIn: 40 }), "v", 100)).toMatchObject({ start: 40 });
  });

  it("backtimes from the timeline Out", () => {
    const { s } = project();
    const p = planEdit(setSequenceMarks(marks(s, "v", 2, 4), { markOut: 299 }), "v", 0);
    expect(p).toMatchObject({ start: 240, frames: 60, sourceIn: 2 });
    expect(p.notes.join()).toMatch(/backtimed from the timeline Out/);
  });

  it("lets the timeline In and Out set the length", () => {
    const { s } = project();
    const t = setSequenceMarks(s, { markIn: 100, markOut: 159 });
    expect(planEdit(marks(t, "v", 5), "v", 0)).toMatchObject({
      start: 100,
      frames: 60,
      sourceIn: 5,
    });
    const back = planEdit(marks(t, "v", undefined, 8), "v", 0);
    expect(back).toMatchObject({ frames: 60, sourceIn: 6 });
    expect(back.notes.join()).toMatch(/backtimed from the source Out/);
    const four = planEdit(marks(t, "v", 5, 10), "v", 0);
    expect(four).toMatchObject({ frames: 60, sourceIn: 5 });
    expect(four.notes.join()).toMatch(/source Out was ignored/);
    expect(planEdit(t, "p", 0)).toMatchObject({ frames: 60, sourceIn: 0 });
  });

  it("explains edits that can't be made", () => {
    const { s } = project();
    const long = setSequenceMarks(marks(s, "v", 15), { markIn: 0, markOut: 299 });
    expect(() => planEdit(long, "v", 0)).toThrow(/needs 10.00 s but v.mp4 has 5.00 s/);
    const early = setSequenceMarks(marks(s, "v", undefined, 1), { markIn: 0, markOut: 59 });
    expect(() => planEdit(early, "v", 0)).toThrow(/needs 2.00 s before the source Out/);
    const before = setSequenceMarks(marks(s, "v", 0, 4), { markOut: 10 });
    expect(() => planEdit(before, "v", 0)).toThrow(/before the beginning of the sequence/);
    expect(() => planEdit(s, "v", 180 * 30 - 10)).toThrow(/Sequence limit/);
    expect(() => planEdit(s, "nope", 0)).toThrow(/Choose a source/);
  });

  it("sends each kind of media to its target track", () => {
    const { s } = project();
    const t = setTarget(setTarget(s, "V2"), "A3");
    expect(planEdit(t, "v", 0).track).toBe("V2");
    expect(planEdit(t, "p", 0).track).toBe("V2");
    expect(planEdit(t, "m", 0).track).toBe("A3");
  });
});

describe("marks", () => {
  it("replace an opposite mark that ends up on the wrong side", () => {
    const { s } = project();
    let m = marks(s, "v", 2, 4);
    m = setSourceMarks(m, "v", { markIn: 5 });
    expect(m.assets[0]).toMatchObject({ markIn: 5 });
    expect(m.assets[0]!.markOut).toBeUndefined();
    let t = setSequenceMarks(s, { markIn: 50, markOut: 80 });
    t = setSequenceMarks(t, { markOut: 20 });
    expect([t.markIn, t.markOut]).toEqual([undefined, 20]);
    expect(setSequenceMarks(t, { markIn: 20 }).markOut).toBe(20); // a one-frame range
  });

  it("are refused on stills, dropped outside the media, and cleared with null", () => {
    const { s } = project();
    expect(() => setSourceMarks(s, "p", { markIn: 1 })).toThrow(/Stills/);
    const m = setSourceMarks(s, "v", { markIn: 25, markOut: -1 });
    expect(m.assets[0]!.markIn).toBeUndefined();
    expect(m.assets[0]!.markOut).toBeUndefined();
    const t = setSequenceMarks(setSequenceMarks(s, { markIn: 5, markOut: 9 }), { markIn: null });
    expect([t.markIn, t.markOut]).toEqual([undefined, 9]);
  });

  it("mark a clip's span", () => {
    const { s, ids } = project();
    const t = markClip(s, ids.b);
    expect([t.markIn, t.markOut]).toEqual([300, 599]);
  });

  it("are saved, sanitized on load and re-timed with the frame rate", () => {
    const { s } = project();
    const t = setTarget(setSequenceMarks(marks(s, "v", 2, 4), { markIn: 30, markOut: 59 }), "V2");
    const back = parseSequence(JSON.parse(JSON.stringify(t)));
    expect(back.assets[0]).toMatchObject({ markIn: 2, markOut: 4 });
    expect([back.markIn, back.markOut, back.targets]).toEqual([30, 59, { video: "V2" }]);
    const bad = JSON.parse(JSON.stringify(t));
    bad.assets[0].markIn = "x";
    bad.assets[0].markOut = 99;
    bad.assets[2].markIn = 1; // a still
    bad.markIn = 1.5;
    bad.markOut = -3;
    bad.targets = { video: "A1", audio: "A2" };
    const clean = parseSequence(bad);
    expect(clean.assets[0]!.markIn).toBeUndefined();
    expect(clean.assets[0]!.markOut).toBeUndefined();
    expect(clean.assets[2]!.markIn).toBeUndefined();
    expect([clean.markIn, clean.markOut, clean.targets]).toEqual([
      undefined,
      undefined,
      { audio: "A2" },
    ]);
    const slower = changeFps(t, 24);
    expect([slower.markIn, slower.markOut]).toEqual([24, 47]);
  });
});

describe("overwrite", () => {
  it("replaces what's on the target track for the clip's length, nothing else moves", () => {
    const { s } = project();
    const plan = planEdit(marks(s, "v", 10, 12), "v", 250);
    const o = overwriteEdit(s, plan);
    expect(track(o, "V1")).toEqual([
      [0, 250, 0],
      [250, 60, 300],
      [310, 290, 10],
    ]);
    expect(track(o, "A1")).toEqual([[0, 900, 0]]);
  });

  it("fills a timeline range exactly, removing clips inside it", () => {
    const { s } = project();
    const t = setSequenceMarks(s, { markIn: 200, markOut: 449 });
    const o = overwriteEdit(t, planEdit(t, "p", 0));
    expect(track(o, "V1")).toEqual([
      [0, 200, 0],
      [200, 250, 0],
      [450, 150, 150],
    ]);
  });
});

describe("insert", () => {
  it("pushes everything after the edit point later on every unlocked track", () => {
    const { s } = project();
    const plan = planEdit(marks(s, "v", 10, 12), "v", 250);
    const i = insertEdit(s, plan);
    expect(track(i, "V1")).toEqual([
      [0, 250, 0],
      [250, 60, 300],
      [310, 50, 250],
      [360, 300, 0],
    ]);
    // The music is split and its second half moves too, so picture and sound stay in sync.
    expect(track(i, "A1")).toEqual([
      [0, 250, 0],
      [310, 650, 250],
    ]);
  });

  it("leaves locked tracks where they are", () => {
    const { s } = project();
    const locked = { ...s, tracks: s.tracks.map((t) => ({ ...t, locked: t.id === "A1" })) };
    const i = insertEdit(locked, planEdit(marks(locked, "v", 10, 12), "v", 250));
    expect(track(i, "A1")).toEqual([[0, 900, 0]]);
    const target = { ...s, tracks: s.tracks.map((t) => ({ ...t, locked: t.id === "V1" })) };
    expect(() => insertEdit(target, planEdit(target, "v", 0))).toThrow(/V1 is locked/);
  });

  it("refuses to push clips past the sequence limit", () => {
    let { s } = project();
    s = patchItem(s, s.items.find((c) => c.track === "A1")!.id, { start: 180 * 30 - 900 });
    expect(() => insertEdit(s, planEdit(s, "v", 0))).toThrow(/past the 180-second limit/);
  });
});

describe("lift and extract", () => {
  it("lift leaves a gap on every unlocked track", () => {
    const { s } = project();
    const l = liftRange(setSequenceMarks(s, { markIn: 100, markOut: 199 }));
    expect(track(l, "V1")).toEqual([
      [0, 100, 0],
      [200, 100, 200],
      [300, 300, 0],
    ]);
    expect(track(l, "A1")).toEqual([
      [0, 100, 0],
      [200, 700, 200],
    ]);
  });

  it("extract closes the gap and clears the marks", () => {
    const { s } = project();
    const x = extractRange(setSequenceMarks(s, { markIn: 100, markOut: 199 }));
    expect(track(x, "V1")).toEqual([
      [0, 100, 0],
      [100, 100, 200],
      [200, 300, 0],
    ]);
    expect(track(x, "A1")).toEqual([
      [0, 100, 0],
      [100, 700, 200],
    ]);
    expect([x.markIn, x.markOut]).toEqual([undefined, undefined]);
    expect(Math.max(...x.items.map(end))).toBe(800);
  });

  it("need both timeline marks, and lift needs something to remove", () => {
    const { s } = project();
    expect(() => liftRange(setSequenceMarks(s, { markIn: 10 }))).toThrow(/Mark an In and an Out/);
    const empty = setSequenceMarks(s, { markIn: 1000, markOut: 1100 });
    expect(() => liftRange(empty)).toThrow(/Nothing to remove/);
  });
});
