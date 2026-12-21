import { describe, expect, it } from "vitest";
import { addItem, addTransition, fresh, patchItem, type Item, type Sequence } from "./model";
import {
  edgeRange,
  extendTo,
  neighbour,
  rippleTrimTo,
  slideItem,
  slideRange,
  slipItem,
  slipRange,
  trimEdge,
} from "./trim";

/**
 * V1 at 30 fps, a 20 s source (600 frames):
 *   A [0, 60) from source 2 s · B [60, 120) from 5 s · gap · C [150, 180) from 0 s
 * plus a clip on A1 that no V1 edit may touch.
 */
function project() {
  let s = fresh();
  s.assets = [
    {
      id: "v",
      name: "v.mp4",
      kind: "video",
      size: 1,
      lastModified: 0,
      duration: 20,
      origin: 0,
      width: 1920,
      height: 1080,
      hasAudio: true,
      peaks: [],
    },
    {
      id: "p",
      name: "still.png",
      kind: "image",
      size: 1,
      lastModified: 0,
      duration: 5,
      origin: 0,
      width: 100,
      height: 100,
      hasAudio: false,
      peaks: [],
    },
  ];
  const place = (track: "V1" | "A1", start: number, frames: number, sourceIn: number) => {
    s = addItem(s, "v", track, start);
    s = patchItem(s, s.items.at(-1)!.id, { start, frames, sourceIn });
    return s.items.at(-1)!.id;
  };
  const ids = {
    a: place("V1", 0, 60, 2),
    b: place("V1", 60, 60, 5),
    c: place("V1", 150, 30, 0),
    music: place("A1", 0, 300, 0),
  };
  return { s, ids };
}
const at = (s: Sequence, id: string): Item => s.items.find((c) => c.id === id)!;
const span = (s: Sequence, id: string) => {
  const c = at(s, id);
  return [c.start, c.frames, Math.round(c.sourceIn * s.fps)];
};

describe("trim (select tool)", () => {
  it("trims an out edge, opening or closing a gap, and stops at the next clip", () => {
    const { s, ids } = project();
    expect(span(trimEdge(s, ids.b, "out", -20, "trim"), ids.b)).toEqual([60, 40, 150]);
    expect(edgeRange(s, ids.b, "out", "trim")).toEqual({ lo: -59, hi: 30 });
    const long = trimEdge(s, ids.b, "out", 999, "trim");
    expect(span(long, ids.b)).toEqual([60, 90, 150]);
    expect(span(long, ids.c)).toEqual([150, 30, 0]);
    expect(span(long, ids.music)).toEqual([0, 300, 0]);
  });

  it("trims an in edge from the head, keeping the content in place", () => {
    const { s, ids } = project();
    const t = trimEdge(s, ids.c, "in", 10, "trim");
    expect(span(t, ids.c)).toEqual([160, 20, 10]);
    // Back out: limited by C's own source (it starts at 0 s) …
    expect(edgeRange(t, ids.c, "in", "trim")).toEqual({ lo: -10, hi: 19 });
    // … or by B's end when there's more media.
    expect(edgeRange(s, ids.b, "in", "trim").lo).toBe(0);
    const freed = trimEdge(s, ids.a, "out", -30, "trim");
    expect(edgeRange(freed, ids.b, "in", "trim").lo).toBe(-30);
  });

  it("can't run past the end of the source", () => {
    const { s, ids } = project();
    // A: source 2 s + 60 frames, so 600 − 120 = 480 more frames exist, but B is in the way.
    const alone = { ...s, items: s.items.filter((c) => c.id === ids.a) };
    expect(edgeRange(alone, ids.a, "out", "trim").hi).toBe(480);
    expect(edgeRange(alone, ids.a, "in", "trim").lo).toBe(0); // at the sequence start
  });

  it("lets stills and titles grow freely", () => {
    let s = project().s;
    s = addItem(s, "p", "V2", 0);
    const still = s.items.at(-1)!.id;
    expect(edgeRange(s, still, "out", "trim").hi).toBe(180 * 30 - 150);
    expect(slipRange(s, still)).toEqual({ lo: 0, hi: 0 });
  });

  it("keeps keyframes on the picture they animate", () => {
    const { s, ids } = project();
    const keyed = patchItem(s, ids.c, {
      keys: {
        opacity: [
          { f: 0, v: 0 },
          { f: 20, v: 1 },
        ],
      },
    });
    const t = trimEdge(keyed, ids.c, "in", 5, "trim");
    expect(at(t, ids.c).keys!.opacity).toEqual([
      { f: -5, v: 0 },
      { f: 15, v: 1 },
    ]);
    // Out-edge trims don't move them.
    expect(at(trimEdge(keyed, ids.c, "out", -5, "trim"), ids.c).keys).toEqual(
      at(keyed, ids.c).keys,
    );
  });

  it("shrinks fades to fit and refuses locked tracks", () => {
    const { s, ids } = project();
    const faded = patchItem(s, ids.c, { fadeIn: 20, fadeOut: 10 });
    const t = at(trimEdge(faded, ids.c, "out", -15, "trim"), ids.c);
    expect([t.frames, t.fadeIn, t.fadeOut]).toEqual([15, 15, 0]);
    const locked = { ...s, tracks: s.tracks.map((t) => ({ ...t, locked: t.id === "V1" })) };
    expect(() => trimEdge(locked, ids.a, "out", -5, "trim")).toThrow(/locked/);
  });
});

describe("ripple", () => {
  it("moves later clips on the track by the change, nothing else", () => {
    const { s, ids } = project();
    const r = trimEdge(s, ids.a, "out", -20, "ripple");
    expect(span(r, ids.a)).toEqual([0, 40, 60]);
    expect(span(r, ids.b)).toEqual([40, 60, 150]);
    expect(span(r, ids.c)).toEqual([130, 30, 0]);
    expect(span(r, ids.music)).toEqual([0, 300, 0]);
    const grown = trimEdge(s, ids.a, "out", 15, "ripple");
    expect(span(grown, ids.a)).toEqual([0, 75, 60]);
    expect(span(grown, ids.b)).toEqual([75, 60, 150]);
  });

  it("trims a head without moving the clip's start", () => {
    const { s, ids } = project();
    const r = trimEdge(s, ids.b, "in", 10, "ripple");
    expect(span(r, ids.b)).toEqual([60, 50, 160]);
    expect(span(r, ids.c)).toEqual([140, 30, 0]);
    const back = trimEdge(s, ids.b, "in", -30, "ripple");
    expect(span(back, ids.b)).toEqual([60, 90, 120]);
    expect(span(back, ids.c)).toEqual([180, 30, 0]);
  });

  it("stops at the source and the sequence limit", () => {
    const { s, ids } = project();
    expect(edgeRange(s, ids.b, "in", "ripple").lo).toBe(-150); // 5 s of head
    const late = patchItem(s, ids.c, { start: 180 * 30 - 30 });
    expect(edgeRange(late, ids.b, "out", "ripple").hi).toBe(0);
  });

  it("ripple-trims to the playhead (Q and W)", () => {
    const { s, ids } = project();
    const q = rippleTrimTo(s, ids.b, "in", 70);
    expect(span(q, ids.b)).toEqual([60, 50, 160]);
    expect(span(q, ids.c)).toEqual([140, 30, 0]);
    const w = rippleTrimTo(s, ids.b, "out", 100);
    expect(span(w, ids.b)).toEqual([60, 40, 150]);
    expect(span(w, ids.c)).toEqual([130, 30, 0]);
    expect(() => rippleTrimTo(s, ids.b, "in", 60)).toThrow(/inside the clip/);
  });
});

describe("roll", () => {
  it("moves the edit point between touching clips", () => {
    const { s, ids } = project();
    expect(neighbour(s, at(s, ids.a), "out")?.id).toBe(ids.b);
    expect(neighbour(s, at(s, ids.b), "out")).toBeUndefined(); // gap before C
    const r = trimEdge(s, ids.a, "out", 12, "roll");
    expect(span(r, ids.a)).toEqual([0, 72, 60]);
    expect(span(r, ids.b)).toEqual([72, 48, 162]);
    expect(span(trimEdge(s, ids.b, "in", -12, "roll"), ids.b)).toEqual([48, 72, 138]);
    expect(span(r, ids.c)).toEqual([150, 30, 0]);
  });

  it("is limited by both clips' lengths and media", () => {
    const { s, ids } = project();
    // Left: B can lose 59 frames; A has 480 frames of media after its out point.
    expect(edgeRange(s, ids.a, "out", "roll")).toEqual({ lo: -59, hi: 59 });
    // Right edge of the roll limited by B's head (5 s = 150 frames) and A's length.
    const longA = trimEdge(s, ids.b, "out", 0, "trim");
    expect(edgeRange(longA, ids.b, "in", "roll").lo).toBe(-59);
  });

  it("falls back to a trim where nothing touches", () => {
    const { s, ids } = project();
    expect(span(trimEdge(s, ids.b, "out", 10, "roll"), ids.b)).toEqual([60, 70, 150]);
  });

  it("keeps a transition across the edit", () => {
    const { s, ids } = project();
    const x = addTransition(s, ids.b, 0.5); // B moves to overlap A by 15 frames
    expect(at(x, ids.b).transition?.frames).toBe(15);
    const r = trimEdge(x, ids.b, "in", 10, "roll");
    expect(at(r, ids.b).transition?.frames).toBe(15);
    expect(span(r, ids.a)).toEqual([0, 70, 60]);
    expect(span(r, ids.b)).toEqual([55, 50, 160]);
  });
});

describe("transitions under trims", () => {
  it("follow the overlap, and go when the clips no longer meet", () => {
    const { s, ids } = project();
    const x = addTransition(s, ids.b, 0.5);
    expect(at(trimEdge(x, ids.a, "out", 5, "trim"), ids.b).transition?.frames).toBe(20);
    expect(at(trimEdge(x, ids.a, "out", -15, "trim"), ids.b).transition).toBeUndefined();
    // Ripple keeps the overlap but can't push B back past A's start.
    const r = trimEdge(x, ids.a, "out", -100, "ripple");
    expect(at(r, ids.b).transition?.frames).toBe(15);
    expect(at(r, ids.b).start).toBeGreaterThan(0);
  });
});

describe("slip", () => {
  it("changes the source range without moving the clip", () => {
    const { s, ids } = project();
    expect(slipRange(s, ids.b)).toEqual({ lo: -150, hi: 600 - 150 - 60 });
    const t = slipItem(s, ids.b, 30);
    expect(span(t, ids.b)).toEqual([60, 60, 180]);
    expect(span(slipItem(s, ids.b, -999), ids.b)).toEqual([60, 60, 0]);
    expect(span(slipItem(s, ids.b, 999), ids.b)).toEqual([60, 60, 540]);
  });
});

describe("slide", () => {
  it("moves the clip and trims its touching neighbours", () => {
    const { ids, s: base } = project();
    let s = base;
    s = patchItem(s, ids.c, { start: 120, sourceIn: 1 }); // A | B | C all touching
    // Left: limited by C's 1 s of head media; right: by C's length and A's media.
    expect(slideRange(s, ids.b)).toEqual({ lo: -30, hi: 29 });
    const r = slideItem(s, ids.b, 10);
    expect(span(r, ids.a)).toEqual([0, 70, 60]);
    expect(span(r, ids.b)).toEqual([70, 60, 150]);
    expect(span(r, ids.c)).toEqual([130, 20, 40]);
    const l = slideItem(s, ids.b, -10);
    expect(span(l, ids.a)).toEqual([0, 50, 60]);
    expect(span(l, ids.b)).toEqual([50, 60, 150]);
    expect(span(l, ids.c)).toEqual([110, 40, 20]);
    // A next clip with no media before its in point stops a slide to the left.
    expect(slideRange(patchItem(s, ids.c, { sourceIn: 0 }), ids.b).lo).toBe(0);
  });

  it("fills a gap on a side with no neighbour", () => {
    const { s, ids } = project();
    // B touches A on the left; the gap before C is on the right.
    expect(slideRange(s, ids.b)).toEqual({ lo: -59, hi: 30 });
    const r = slideItem(s, ids.b, 30);
    expect(span(r, ids.a)).toEqual([0, 90, 60]);
    expect(span(r, ids.b)).toEqual([90, 60, 150]);
    expect(span(r, ids.c)).toEqual([150, 30, 0]);
  });
});

describe("extend edit (E)", () => {
  it("moves the nearer edge to the playhead", () => {
    const { s, ids } = project();
    expect(span(extendTo(s, ids.b, 130), ids.b)).toEqual([60, 70, 150]);
    expect(span(extendTo(s, ids.b, 110), ids.b)).toEqual([60, 50, 150]);
  });

  it("explains why it can't", () => {
    const { s, ids } = project();
    expect(() => extendTo(s, ids.c, 135)).toThrow(/media before its in point/);
    expect(() => extendTo(s, ids.b, 175)).toThrow(/another clip is in the way/);
  });
});
