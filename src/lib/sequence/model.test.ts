import { describe, it, expect } from "vitest";
import {
  fresh,
  addItem,
  patchItem,
  splitItem,
  deleteItem,
  removeAsset,
  crossfade,
  addTransition,
  removeTransition,
  transitionFrames,
  clipLevel,
  changeFps,
  parseSequence,
  snapFrame,
  totalFrames,
  type Sequence,
} from "./model";
function fixture(): Sequence {
  const s = fresh();
  s.assets = [
    {
      id: "source",
      name: "camera.mp4",
      kind: "video",
      size: 100,
      lastModified: 1,
      duration: 10,
      origin: 2,
      width: 1920,
      height: 1080,
      hasAudio: true,
      peaks: [0.5],
    },
  ];
  return s;
}
function pair() {
  let s = addItem(fixture(), "source", "V1", 0);
  s = addItem(s, "source", "V1", 300);
  return s;
}
describe("sequence editing", () => {
  it("split keeps linked audio source time and frame boundaries", () => {
    const s = addItem(fixture(), "source", "V1", 30),
      next = splitItem(s, s.items[0]!.id, 105);
    expect(next.items.map((c) => [c.start, c.frames, c.sourceIn])).toEqual([
      [30, 75, 0],
      [105, 225, 2.5],
    ]);
    expect(totalFrames(next)).toBe(330);
  });
  it("ripple deletes only the selected track", () => {
    let s = pair();
    s = addItem(s, "source", "A1", 300);
    const next = deleteItem(s, s.items[0]!.id, true);
    expect(next.items.map((c) => [c.track, c.start])).toEqual([
      ["V1", 0],
      ["A1", 300],
    ]);
  });
  it("rejects ripple on overlaps and locked edits", () => {
    const s = pair(),
      second = s.items[1]!;
    const overlap = patchItem(s, second.id, { start: 200 });
    expect(() => deleteItem(overlap, overlap.items[0]!.id, true)).toThrow("non-overlapping");
    s.tracks[0]!.locked = true;
    expect(() => splitItem(s, s.items[0]!.id, 100)).toThrow("locked");
    expect(() => patchItem(s, second.id, { track: "V2" })).toThrow("locked");
  });
  it("crossfades complementary audio without double dimming the picture", () => {
    const s = pair(),
      next = crossfade(s, s.items[1]!.id);
    const [a, b] = next.items;
    expect(b!.start).toBe(285);
    expect(clipLevel(next, a!, 292.5, true) + clipLevel(next, b!, 292.5, true)).toBeCloseTo(1);
    expect(clipLevel(next, a!, 292.5)).toBe(1);
    expect(clipLevel(next, b!, 292.5)).toBeCloseTo(0.5);
  });
  it("adds, restyles, lengthens and removes transitions of any style", () => {
    const s = pair();
    let next = addTransition(s, s.items[1]!.id, 1, { kind: "push", edge: "top" });
    let b = next.items[1]!;
    expect(b.start).toBe(270);
    expect(b.transition).toEqual({ from: s.items[0]!.id, frames: 30, kind: "push", edge: "top" });
    // Only cross dissolves fade the incoming picture; every style crossfades the sound.
    expect(clipLevel(next, b, 285)).toBe(1);
    expect(clipLevel(next, b, 285, true)).toBeCloseTo(0.5);
    // Restyling or changing the length re-places the clip against the previous one.
    next = addTransition(next, b.id, 0.5, { kind: "dip-white" });
    b = next.items[1]!;
    expect([b.start, transitionFrames(next, b), b.transition!.kind]).toEqual([
      285,
      15,
      "dip-white",
    ]);
    expect(b.transition!.edge).toBeUndefined();
    next = addTransition(next, b.id, 2, { kind: "dip-white" });
    expect(next.items[1]!.start).toBe(240);
    // Removing it makes a straight cut where the previous clip ends.
    const cut = removeTransition(next, b.id);
    expect(cut.items[1]!.transition).toBeUndefined();
    expect(cut.items[1]!.start).toBe(300);
    // A stored style survives a round trip; an unknown one becomes a cross dissolve.
    const saved = JSON.parse(JSON.stringify(next)) as Sequence;
    expect(parseSequence(saved).items[1]!.transition!.kind).toBe("dip-white");
    saved.items[1]!.transition = { ...saved.items[1]!.transition!, kind: "spin" as never };
    expect(parseSequence(saved).items[1]!.transition).toEqual({ from: s.items[0]!.id, frames: 60 });
  });
  it("keeps valid blend modes and keys through a save, and drops malformed ones", () => {
    let s = pair();
    const key = { color: "#00b140", similarity: 0.4, smoothness: 0.15, spill: 0.5 };
    s = patchItem(s, s.items[0]!.id, { blend: "screen", key });
    const saved = JSON.parse(JSON.stringify(s)) as Sequence;
    expect(parseSequence(saved).items[0]).toMatchObject({ blend: "screen", key });
    saved.items[0] = { ...saved.items[0]!, blend: "dissolve" as never, key: { color: 3 } as never };
    const back = parseSequence(saved).items[0]!;
    expect("blend" in back || "key" in back).toBe(false);
  });
  it("clears invalid transitions when a clip moves", () => {
    let s = pair();
    s = crossfade(s, s.items[1]!.id);
    s = patchItem(s, s.items[1]!.id, { start: 400 });
    expect(s.items[1]!.transition).toBeUndefined();
  });
  it("protects source ranges and the 180 second limit", () => {
    const s = pair();
    expect(() => patchItem(s, s.items[0]!.id, { sourceIn: 5 })).toThrow("source media");
    expect(() => patchItem(s, s.items[0]!.id, { start: 5400 })).toThrow("limit");
  });
  it("changing fps preserves source in and valid fades", () => {
    let s = addItem(fixture(), "source", "V1", 0);
    s = patchItem(s, s.items[0]!.id, { frames: 3, fadeIn: 1, fadeOut: 2, sourceIn: 2 });
    s = changeFps(s, 24);
    expect(() => parseSequence(s)).not.toThrow();
    expect(s.items[0]!.sourceIn).toBe(2);
  });
  it("snap only within tolerance and excludes dragged clip", () => {
    const s = pair();
    expect(snapFrame(s, 297)).toBe(300);
    expect(snapFrame(s, 296.2)).toBe(296);
    expect(snapFrame(s, 299, s.items[0]!.id)).toBe(300);
  });
  it("rejects malformed projects, foreign tracks and NaN", () => {
    const s = pair();
    expect(parseSequence(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(() => parseSequence({ ...s, items: [{ ...s.items[0], volume: NaN }] })).toThrow();
    expect(() => parseSequence({ ...s, tracks: [] })).toThrow();
    expect(() => parseSequence({ ...s, items: [{ ...s.items[0], track: "V9" }] })).toThrow();
  });
  it("mute affects audio while hide affects only the picture", () => {
    const s = pair();
    s.tracks[0]!.muted = true;
    expect(clipLevel(s, s.items[0]!, 30, true)).toBe(0);
    expect(clipLevel(s, s.items[0]!, 30)).toBe(1);
    s.tracks[0]!.hidden = true;
    expect(clipLevel(s, s.items[0]!, 30)).toBe(0);
  });
});

describe("removeAsset", () => {
  function twoSources() {
    const s = pair();
    s.assets = [...s.assets, { ...s.assets[0]!, id: "music", name: "song.mp3", kind: "audio" }];
    return addItem(s, "music", "A1", 0);
  }
  it("removes the source and every clip that uses it, keeping the rest", () => {
    const s = removeAsset(twoSources(), "source");
    expect(s.assets.map((a) => a.id)).toEqual(["music"]);
    expect(s.items.map((c) => c.assetId)).toEqual(["music"]);
  });
  it("drops crossfades that pointed at removed clips", () => {
    let s = twoSources();
    const second = s.items.filter((c) => c.assetId === "source")[1]!;
    s = crossfade(s, second.id);
    expect(s.items.some((c) => c.transition)).toBe(true);
    s = removeAsset(s, "source");
    expect(s.items.some((c) => c.transition)).toBe(false);
  });
  it("refuses to touch clips on a locked track", () => {
    const s = twoSources();
    s.tracks = s.tracks.map((t) => (t.id === "V1" ? { ...t, locked: true } : t));
    expect(() => removeAsset(s, "source")).toThrow(/V1 is locked/);
  });
  it("is a no-op for an unknown source", () => {
    const s = twoSources();
    expect(removeAsset(s, "nope")).toBe(s);
  });
});

describe("per-clip grading data", () => {
  it("keeps grades through edits and sanitises them when a project is loaded", () => {
    let s = addItem(fixture(), "source", "V1", 0);
    const id = s.items[0]!.id;
    s = patchItem(s, id, {
      colorGrade: {
        lift: { x: 0, y: 0, master: 0 },
        gamma: { x: 0, y: 0, master: 0 },
        gain: { x: 0.5, y: 0, master: 0 },
        offset: { x: 0, y: 0, master: 0 },
        temperature: 0,
        tint: 0,
        contrast: 1,
        pivot: 0.435,
        saturation: 1,
        curves: {},
      },
      grade: { lookId: "warm", intensity: 0.6 },
    });
    expect(s.items[0]!.colorGrade?.gain.x).toBe(0.5);
    const raw = JSON.parse(JSON.stringify(s));
    raw.items[0].grade = { lookId: 12 }; // malformed look reference
    raw.items[0].colorGrade.saturation = 99; // out of range
    const loaded = parseSequence(raw);
    expect(loaded.items[0]!.grade).toBeUndefined();
    expect(loaded.items[0]!.colorGrade?.saturation).toBe(2);
    expect(loaded.items[0]!.colorGrade?.gain.x).toBe(0.5);
  });
});
