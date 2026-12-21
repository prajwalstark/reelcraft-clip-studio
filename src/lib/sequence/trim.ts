/**
 * Pro trim tools for Sequence Studio: trim, ripple and roll an edit point, slip a clip's
 * content and slide a clip between its neighbours. Every edit works in whole frames on one
 * track, keeps keyframes with the picture they animate and keeps transitions whose clips still
 * overlap.
 */
import {
  MAX_SECONDS,
  assertEditable,
  assetOf,
  cleanTransitions,
  end,
  type Item,
  type Sequence,
} from "./model";
import { ANIMATABLE, normalizeKeys } from "./keyframes";

export type Side = "in" | "out";
export type EdgeMode = "trim" | "ripple" | "roll";
export type TrimTool = "select" | "ripple" | "roll" | "slip" | "slide";
export const TRIM_TOOLS: { id: TrimTool; label: string; key: string; hint: string }[] = [
  {
    id: "select",
    label: "Select",
    key: "V",
    hint: "Drag clips to move them; drag an edge to trim it (gaps open or close)",
  },
  {
    id: "ripple",
    label: "Ripple",
    key: "B",
    hint: "Drag an edge to trim it; later clips on the track move to follow",
  },
  {
    id: "roll",
    label: "Roll",
    key: "R",
    hint: "Drag an edit point to move it; the clip on each side gets longer or shorter",
  },
  {
    id: "slip",
    label: "Slip",
    key: "Y",
    hint: "Drag a clip to change which part of its source plays; it stays in place",
  },
  {
    id: "slide",
    label: "Slide",
    key: "U",
    hint: "Drag a clip along the track; its neighbours trim to make room",
  },
];

/** What a trim gesture can do from here, in frames (lo ≤ 0 ≤ hi). */
export interface Range {
  lo: number;
  hi: number;
}

const has = (a: { kind: string }) => a.kind !== "image" && a.kind !== "title";
/** Frames of source a clip can show from `sourceIn` on (unbounded for stills and titles). */
const sourceFrames = (s: Sequence, c: Item) => {
  const a = assetOf(s, c);
  return has(a) ? Math.floor((a.duration - c.sourceIn) * s.fps + 1e-6) : Infinity;
};
/** Frames of source before a clip's `sourceIn` (unbounded for stills and titles). */
const headroom = (s: Sequence, c: Item) =>
  has(assetOf(s, c)) ? Math.floor(c.sourceIn * s.fps + 1e-6) : Infinity;
const LIMIT = (s: Sequence) => MAX_SECONDS * s.fps;

/** Clips on `c`'s track other than `c` (and the ones listed). */
const others = (s: Sequence, c: Item, ...skip: string[]) =>
  s.items.filter((x) => x.track === c.track && x.id !== c.id && !skip.includes(x.id));

/** The clip whose edit point meets `c`'s edge: touching it, or joined to it by a transition. */
export function neighbour(s: Sequence, c: Item, side: Side): Item | undefined {
  const list = others(s, c);
  if (side === "in")
    return (
      list.find((x) => x.id === c.transition?.from && x.start < c.start) ??
      list.find((x) => end(x) === c.start)
    );
  return (
    list.find((x) => x.transition?.from === c.id && x.start > c.start) ??
    list.find((x) => x.start === end(c))
  );
}

/** Keyframes move with the picture: shift every key by `by` frames. */
function shiftKeys(c: Item, by: number): Item {
  if (!c.keys || !by) return c;
  const keys: NonNullable<Item["keys"]> = {};
  for (const p of ANIMATABLE)
    if (c.keys[p]) keys[p] = c.keys[p]!.map((k) => ({ ...k, f: k.f + by }));
  const { keys: _old, ...rest } = c;
  const shifted = normalizeKeys(keys);
  return shifted ? { ...rest, keys: shifted } : rest;
}

/** A clip with new timing; fades shrink to fit and keys follow `keysBy`. */
function retime(
  s: Sequence,
  c: Item,
  t: { start?: number; frames?: number; sourceDelta?: number; keysBy?: number },
): Item {
  const frames = t.frames ?? c.frames;
  const out: Item = shiftKeys(
    {
      ...c,
      start: t.start ?? c.start,
      frames,
      sourceIn: has(assetOf(s, c))
        ? Math.max(0, c.sourceIn + (t.sourceDelta ?? 0) / s.fps)
        : c.sourceIn,
    },
    t.keysBy ?? 0,
  );
  out.fadeIn = Math.min(out.fadeIn, frames);
  out.fadeOut = Math.min(out.fadeOut, frames - out.fadeIn);
  return out;
}

/** Transitions follow their clips: overlap that changed becomes the new length, or goes. */
function settle(s: Sequence): Sequence {
  const byId = new Map(s.items.map((c) => [c.id, c]));
  return cleanTransitions({
    ...s,
    items: s.items.map((c) => {
      const p = c.transition && byId.get(c.transition.from);
      if (!c.transition || !p || p.track !== c.track || p.start >= c.start) return c;
      const overlap = end(p) - c.start;
      return overlap >= 1 && overlap !== c.transition.frames
        ? { ...c, transition: { ...c.transition, frames: overlap } }
        : c;
    }),
  });
}

const replace = (s: Sequence, changed: Item[]): Sequence => {
  const map = new Map(changed.map((c) => [c.id, c]));
  return { ...s, items: s.items.map((c) => map.get(c.id) ?? c) };
};

const clampTo = (r: Range, d: number) => Math.min(r.hi, Math.max(r.lo, Math.round(d)));
const get = (s: Sequence, itemId: string) => {
  const c = s.items.find((x) => x.id === itemId);
  if (!c) throw new Error("That clip is no longer in the sequence.");
  assertEditable(s, c.track);
  return c;
};

/**
 * How far an edge can move. `d` > 0 moves it later. Trim stops at the next clip it doesn't
 * already overlap; ripple moves later clips instead; roll trims the clip on the other side.
 */
function edgeRangeRaw(s: Sequence, itemId: string, side: Side, mode: EdgeMode): Range {
  const c = get(s, itemId);
  if (mode === "roll") {
    const n = neighbour(s, c, side);
    if (!n) return edgeRangeRaw(s, itemId, side, "trim");
    const [left, right] = side === "out" ? [c, n] : [n, c];
    return {
      lo: -Math.min(left.frames - 1, headroom(s, right)),
      hi: Math.min(right.frames - 1, sourceFrames(s, left) - left.frames),
    };
  }
  if (mode === "ripple") {
    // Every later clip moves by the change. One that overlaps this clip (a transition) has to
    // stay after its start, and nothing may be pushed past the sequence limit.
    const later = others(s, c).filter((x) => x.start > c.start);
    const shrink = Math.min(
      c.frames - 1,
      ...later.filter((x) => x.start < end(c)).map((x) => x.start - c.start - 1),
    );
    const room = LIMIT(s) - Math.max(end(c), ...later.map(end));
    return side === "out"
      ? { lo: -shrink, hi: Math.max(0, Math.min(sourceFrames(s, c) - c.frames, room)) }
      : { lo: -Math.max(0, Math.min(headroom(s, c), room)), hi: shrink };
  }
  if (side === "out") {
    // Stop at the next clip this edge doesn't already overlap, or a frame before the end of
    // one it does (a transition partner).
    const stops = others(s, c).flatMap((x) =>
      x.start >= end(c) ? [x.start] : x.start > c.start ? [end(x) - 1] : [],
    );
    const hi = Math.min(
      sourceFrames(s, c) - c.frames,
      LIMIT(s) - end(c),
      ...stops.map((x) => x - end(c)),
    );
    return { lo: -(c.frames - 1), hi: Math.max(0, hi) };
  }
  // In edge: d > 0 shortens the clip from its head.
  const stops = others(s, c).flatMap((x) =>
    end(x) <= c.start ? [end(x)] : x.start < c.start ? [x.start + 1] : [],
  );
  const lo = Math.max(c.start - headroom(s, c), 0, ...stops) - c.start;
  return { lo: Math.min(0, lo), hi: c.frames - 1 };
}

/**
 * Move clip `itemId`'s `side` edge by `d` frames (clamped to what's possible):
 * - trim: only this clip changes; a gap opens or closes.
 * - ripple: later clips on the track move by the change, so no gap opens. The in edge keeps
 *   the clip's start and trims its head.
 * - roll: the edit point moves; the clip on the other side gets shorter or longer to match.
 */
export function trimEdge(
  s: Sequence,
  itemId: string,
  side: Side,
  d: number,
  mode: EdgeMode,
): Sequence {
  const c = get(s, itemId);
  d = clampTo(edgeRange(s, itemId, side, mode), d);
  if (!d) return s;
  const n = mode === "roll" ? neighbour(s, c, side) : undefined;
  if (mode === "roll" && n) {
    const [left, right] = side === "out" ? [c, n] : [n, c];
    return settle(
      replace(s, [
        retime(s, left, { frames: left.frames + d }),
        retime(s, right, {
          start: right.start + d,
          frames: right.frames - d,
          sourceDelta: d,
          keysBy: -d,
        }),
      ]),
    );
  }
  if (mode === "ripple") {
    const change = side === "out" ? d : -d;
    const later = others(s, c).filter((x) => x.start > c.start);
    return settle(
      replace(s, [
        side === "out"
          ? retime(s, c, { frames: c.frames + d })
          : retime(s, c, { frames: c.frames - d, sourceDelta: d, keysBy: -d }),
        ...later.map((x) => ({ ...x, start: x.start + change })),
      ]),
    );
  }
  return settle(
    replace(s, [
      side === "out"
        ? retime(s, c, { frames: c.frames + d })
        : retime(s, c, { start: c.start + d, frames: c.frames - d, sourceDelta: d, keysBy: -d }),
    ]),
  );
}

/** How far a clip's content can slip (frames of source; > 0 shows later material). */
function slipRangeRaw(s: Sequence, itemId: string): Range {
  const c = get(s, itemId);
  if (!has(assetOf(s, c))) return { lo: 0, hi: 0 };
  return { lo: -headroom(s, c), hi: Math.max(0, sourceFrames(s, c) - c.frames) };
}

/** Slip: play a different part of the source in the same place on the timeline. */
export function slipItem(s: Sequence, itemId: string, d: number): Sequence {
  const c = get(s, itemId);
  d = clampTo(slipRange(s, itemId), d);
  if (!d) return s;
  return replace(s, [retime(s, c, { sourceDelta: d })]);
}

/** How far a clip can slide: its touching neighbours trim, gaps fill or open. */
function slideRangeRaw(s: Sequence, itemId: string): Range {
  const c = get(s, itemId);
  const prev = neighbour(s, c, "in"),
    next = neighbour(s, c, "out");
  const rest = others(s, c, prev?.id ?? "", next?.id ?? "");
  // Moving left (d < 0): the previous clip shortens, or the gap before the clip shrinks.
  // (A previous clip joined by a transition keeps its overlap, so it can shorten less.)
  const lo = prev
    ? -(prev.frames - 1 - Math.max(0, end(prev) - c.start))
    : Math.max(0, ...rest.filter((x) => end(x) <= c.start).map(end)) - c.start;
  // …and the next clip shows earlier source as its head grows back.
  const loNext = next ? -headroom(s, next) : -Infinity;
  // Moving right: the previous clip extends into its source, the next one shortens.
  const hi = next
    ? next.frames - 1
    : Math.min(LIMIT(s), ...rest.filter((x) => x.start >= end(c)).map((x) => x.start)) - end(c);
  const hiPrev = prev ? sourceFrames(s, prev) - prev.frames : Infinity;
  return { lo: Math.min(0, Math.max(lo, loNext)), hi: Math.max(0, Math.min(hi, hiPrev)) };
}

/** Slide: move the clip along its track, trimming the touching clip on each side to match. */
export function slideItem(s: Sequence, itemId: string, d: number): Sequence {
  const c = get(s, itemId);
  d = clampTo(slideRange(s, itemId), d);
  if (!d) return s;
  const prev = neighbour(s, c, "in"),
    next = neighbour(s, c, "out");
  return settle(
    replace(s, [
      { ...c, start: c.start + d },
      ...(prev ? [retime(s, prev, { frames: prev.frames + d })] : []),
      ...(next
        ? [
            retime(s, next, {
              start: next.start + d,
              frames: next.frames - d,
              sourceDelta: d,
              keysBy: -d,
            }),
          ]
        : []),
    ]),
  );
}

/**
 * Ripple-trim to the playhead (Q / W): remove the part of the clip before (`in`) or after
 * (`out`) `frame`, and close the gap on its track.
 */
export function rippleTrimTo(s: Sequence, itemId: string, side: Side, frame: number): Sequence {
  const c = get(s, itemId);
  const f = Math.round(frame);
  if (f <= c.start || f >= end(c)) throw new Error("Put the playhead inside the clip first.");
  return trimEdge(s, itemId, side, side === "in" ? f - c.start : f - end(c), "ripple");
}

/**
 * Extend edit (E): move the clip's nearer edge to the playhead, trimming (so a gap opens or
 * closes) as far as its media and its neighbours allow.
 */
export function extendTo(s: Sequence, itemId: string, frame: number): Sequence {
  const c = get(s, itemId);
  const f = Math.round(frame);
  const side: Side = Math.abs(f - c.start) <= Math.abs(f - end(c)) ? "in" : "out";
  const d = side === "in" ? f - c.start : f - end(c);
  if (!d) return s;
  const r = edgeRange(s, itemId, side, "trim");
  if (d < r.lo || d > r.hi) {
    const why =
      side === "in"
        ? d < 0
          ? "there isn't that much media before its in point, or another clip is in the way"
          : "a clip needs at least one frame"
        : d > 0
          ? "there isn't that much media after its out point, or another clip is in the way"
          : "a clip needs at least one frame";
    throw new Error(`Can't extend ${side === "in" ? "the start" : "the end"} that far: ${why}.`);
  }
  return trimEdge(s, itemId, side, d, "trim");
}

/** Ranges never report −0 (it reads oddly and compares unequal with Object.is). */
const tidy = (r: Range): Range => ({ lo: r.lo + 0, hi: r.hi + 0 });
export const edgeRange = (s: Sequence, itemId: string, side: Side, mode: EdgeMode) =>
  tidy(edgeRangeRaw(s, itemId, side, mode));
export const slipRange = (s: Sequence, itemId: string) => tidy(slipRangeRaw(s, itemId));
export const slideRange = (s: Sequence, itemId: string) => tidy(slideRangeRaw(s, itemId));
