import { describe, expect, it } from "vitest";
import { NEUTRAL_GRADE } from "@/lib/reelforge/grading/primaries";
import {
  type Copied,
  attributesPatch,
  copyableGroups,
  pasteAttributes,
  pasteSummary,
  targetIds,
} from "./attributes";
import { addItem, addTitle, changeFps, fresh, patchItem, type Item, type Sequence } from "./model";

function seq(): Sequence {
  let s = fresh();
  s.assets = [
    {
      id: "cam",
      name: "cam.mp4",
      kind: "video",
      size: 1,
      lastModified: 1,
      duration: 30,
      origin: 0,
      width: 1920,
      height: 1080,
      hasAudio: true,
      peaks: [],
    },
    {
      id: "music",
      name: "music.mp3",
      kind: "audio",
      size: 1,
      lastModified: 1,
      duration: 30,
      origin: 0,
      width: 0,
      height: 0,
      hasAudio: true,
      peaks: [],
    },
  ];
  s = addItem(s, "cam", "V1", 0); // 900 frames
  s = addItem(s, "cam", "V2", 0);
  s = patchItem(s, s.items[1]!.id, { frames: 450 });
  s = addItem(s, "music", "A1", 0);
  return addTitle(s, 0, { track: "V3" });
}
const ids = (s: Sequence) => ({
  v1: s.items[0]!.id,
  v2: s.items[1]!.id,
  a1: s.items[2]!.id,
  title: s.items[3]!.id,
});
const copy = (s: Sequence, c: Item): Copied => ({
  item: structuredClone(c),
  name: "x",
  fps: s.fps,
});

/** V1 with a bit of everything. */
function styled(s: Sequence) {
  const { v1 } = ids(s);
  return patchItem(s, v1, {
    x: 0.3,
    scale: 0.5,
    rotation: 12,
    cropLeft: 0.2,
    opacity: 0.8,
    fit: "cover",
    fadeIn: 15,
    fadeOut: 9,
    volume: 0.4,
    colorGrade: { ...NEUTRAL_GRADE, saturation: 0 },
    grade: { lookId: "teal", intensity: 0.5 },
    keys: {
      y: [
        { f: 0, v: 0.2 },
        { f: 300, v: 0.8, ease: "smooth" },
      ],
      volume: [{ f: 600, v: 0 }],
    },
  });
}

describe("pasteAttributes", () => {
  it("copies only the chosen groups, keyframes included", () => {
    const s = styled(seq());
    const { v1, v2 } = ids(s);
    const r = pasteAttributes(s, copy(s, s.items[0]!), [v2], ["transform", "crop"]);
    const to = r.sequence.items.find((c) => c.id === v2)!;
    expect(r.changed).toBe(1);
    expect(to).toMatchObject({ x: 0.3, scale: 0.5, rotation: 12, cropLeft: 0.2, opacity: 1 });
    expect(to.fit).toBe("contain"); // not chosen
    expect(to.keys?.y).toEqual(s.items.find((c) => c.id === v1)!.keys!.y); // same frame timing
    expect(to.keys?.volume).toBeUndefined(); // volume not chosen
    expect(to.colorGrade).toBeUndefined();
  });
  it("stretches keyframes to each clip's length on request", () => {
    const s = styled(seq());
    const { v2 } = ids(s); // half the length of V1
    const r = pasteAttributes(s, copy(s, s.items[0]!), [v2], ["transform"], true);
    expect(r.sequence.items.find((c) => c.id === v2)!.keys?.y?.map((k) => k.f)).toEqual([0, 150]);
  });
  it("replaces the target's keyframes for a group, and clears them if the source has none", () => {
    let s = styled(seq());
    const { v2 } = ids(s);
    s = patchItem(s, v2, {
      keys: {
        x: [
          { f: 0, v: 0 },
          { f: 10, v: 1 },
        ],
        opacity: [{ f: 0, v: 0 }],
      },
    });
    const r = pasteAttributes(s, copy(s, s.items[0]!), [v2], ["transform"]);
    const to = r.sequence.items.find((c) => c.id === v2)!;
    expect(to.keys?.x).toBeUndefined(); // V1's x isn't animated
    expect(to.x).toBe(0.3);
    expect(to.keys?.opacity).toEqual([{ f: 0, v: 0 }]); // other groups untouched
  });
  it("brings grades, looks, fit, fades and volume", () => {
    const s = styled(seq());
    const { v2, a1 } = ids(s);
    const all = copyableGroups(s, s.items[0]!);
    expect(all).toEqual([
      "transform",
      "crop",
      "opacity",
      "fit",
      "fades",
      "volume",
      "audioFx",
      "grade",
      "look",
      "effects",
      "blend",
      "key",
    ]);
    const r = pasteAttributes(s, copy(s, s.items[0]!), [v2, a1], all);
    const to = r.sequence.items.find((c) => c.id === v2)!;
    expect(to).toMatchObject({ fit: "cover", fadeIn: 15, fadeOut: 9, volume: 0.4 });
    expect(to.colorGrade?.saturation).toBe(0);
    expect(to.grade).toEqual({ lookId: "teal", intensity: 0.5 });
    // The audio clip takes only what suits it: fades and volume (with its keyframe).
    const audio = r.sequence.items.find((c) => c.id === a1)!;
    expect(audio).toMatchObject({ fadeIn: 15, volume: 0.4, x: 0.5 });
    expect(audio.keys?.volume).toEqual([{ f: 600, v: 0 }]);
    expect(audio.colorGrade).toBeUndefined();
    expect(r.changed).toBe(2);
  });
  it("titles share style and animation but keep their own words", () => {
    let s = seq();
    const { title } = ids(s);
    s = addTitle(s, 300, { track: "V3", title: { text: "Second" } });
    const second = s.items[4]!.id;
    s = patchItem(s, title, {
      title: {
        ...s.items[3]!.title!,
        color: "#ff0000",
        size: 0.2,
        animIn: { type: "typewriter", duration: 1 },
      },
    });
    const src = copy(
      s,
      s.items.find((c) => c.id === title)!,
    );
    expect(copyableGroups(s, src.item)).toEqual([
      "transform",
      "crop",
      "opacity",
      "fades",
      "effects",
      "blend",
      "titleStyle",
      "titleAnim",
    ]);
    const styleOnly = pasteAttributes(s, src, [second], ["titleStyle"]).sequence;
    const t = styleOnly.items.find((c) => c.id === second)!.title!;
    expect(t).toMatchObject({ text: "Second", color: "#ff0000", size: 0.2 });
    expect(t.animIn).toBeUndefined();
    const withAnim = pasteAttributes(s, src, [second], ["titleStyle", "titleAnim"]).sequence;
    expect(withAnim.items.find((c) => c.id === second)!.title!.animIn?.type).toBe("typewriter");
  });
  it("skips locked clips, unsuitable clips and the source, and says so", () => {
    const s = styled(seq());
    const { v1, v2, a1, title } = ids(s);
    s.tracks = s.tracks.map((t) => (t.id === "V2" ? { ...t, locked: true } : t));
    const r = pasteAttributes(s, copy(s, s.items[0]!), [v1, v2, a1, title], ["grade"]);
    expect(r).toMatchObject({ changed: 0, locked: 1, unsuited: 2 });
    expect(pasteSummary(r)).toBe(
      "Pasted to 0 clips · 1 on locked tracks skipped · 2 that can't take these settings skipped.",
    );
  });
  it("re-times keyframes and fades when the frame rate changed since copying", () => {
    const s = styled(seq());
    const src = copy(s, s.items[0]!);
    const at24 = changeFps(s, 24);
    const { v2 } = ids(at24);
    const to = pasteAttributes(at24, src, [v2], ["transform", "fades"]).sequence.items.find(
      (c) => c.id === v2,
    )!;
    expect(to.keys?.y?.map((k) => k.f)).toEqual([0, 240]);
    expect([to.fadeIn, to.fadeOut]).toEqual([12, 7]);
  });
  it("works from a snapshot even after the source is deleted", () => {
    const s = styled(seq());
    const src = copy(s, s.items[0]!);
    const without = { ...s, items: s.items.slice(1) };
    const r = pasteAttributes(without, src, [ids(s).v2], ["opacity"]);
    expect(r.sequence.items[0]!.opacity).toBe(0.8);
  });
});

describe("compositing attributes", () => {
  it("pastes blend modes to any picture and keys only to media", () => {
    let s = seq();
    const { v1, v2, title } = ids(s);
    const key = { color: "#0047bb", similarity: 0.5, smoothness: 0.1, spill: 0.3 };
    s = patchItem(s, v1, { blend: "multiply", key });
    const from = s.items.find((c) => c.id === v1)!;
    const r = pasteAttributes(s, copy(s, from), [v2, title], ["blend", "key"]);
    const at = (id: string) => r.sequence.items.find((c) => c.id === id)!;
    expect(at(v2)).toMatchObject({ blend: "multiply", key });
    expect(at(v2).key).not.toBe(from.key);
    expect(at(title).blend).toBe("multiply");
    expect(at(title).key).toBeUndefined();
    // Pasting from a plain clip clears them.
    const plain = s.items.find((c) => c.id === v2)!;
    const back = pasteAttributes(r.sequence, copy(s, plain), [v1], ["blend", "key"]).sequence;
    expect(back.items.find((c) => c.id === v1)).toMatchObject({ blend: undefined, key: undefined });
  });
});

describe("targetIds", () => {
  it("resolves selected clips, the source's track, or every video clip", () => {
    const s = seq();
    const { v1, v2, title } = ids(s);
    expect(targetIds(s, s.items[0], "selected", [v2])).toEqual([v2]);
    expect(targetIds(s, s.items[0], "track", [])).toEqual([v1]);
    expect(targetIds(s, s.items[0], "video", [])).toEqual([v1, v2, title]);
  });
});

describe("attributesPatch", () => {
  it("leaves keys alone when only non-keyframed groups are pasted", () => {
    const s = styled(seq());
    const p = attributesPatch(s.items[0]!, s.items[1]!, ["fit", "look"], {
      stretch: false,
      ratio: 1,
    });
    expect("keys" in p).toBe(false);
  });
});
