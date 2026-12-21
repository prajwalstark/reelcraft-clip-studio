// Smart cut: find dead air, filler words, stutters and retakes in a clip's speech, and cut
// them out of the timeline. Detection works on timed words (from on-device transcription)
// plus the clip's loudness; applying the cuts is a pure timeline edit (one undo step).
import type { Word } from "@/lib/reelforge/autocaption-core";
import { splitKeys } from "./keyframes";
import { mapNotes } from "./notes";
import { mapMarkers } from "./markers";
import {
  type Item,
  type Sequence,
  type TrackId,
  cleanTransitions,
  end,
  id,
  isTitle,
} from "./model";

export type CutKind = "silence" | "filler" | "repeat" | "retake";
export const CUT_LABELS: Record<CutKind, string> = {
  silence: "Pause",
  filler: "Filler",
  repeat: "Stutter",
  retake: "Retake",
};

/** A proposed cut, in seconds from the clip's start. */
export interface Cut {
  id: string;
  kind: CutKind;
  start: number;
  end: number;
  /** What is removed (for review). */
  text: string;
}

export interface CutOptions {
  /** Pauses longer than this (seconds) are cut. */
  minPause: number;
  /** Speech kept around each cut so words aren't clipped (seconds). */
  padding: number;
  fillers: boolean;
  retakes: boolean;
}
export const DEFAULT_CUT_OPTIONS: CutOptions = {
  minPause: 0.6,
  padding: 0.15,
  fillers: true,
  retakes: true,
};

/** Sounds that are only ever hesitation, never content. */
const FILLERS = new Set([
  "um",
  "umm",
  "uh",
  "uhh",
  "uhm",
  "erm",
  "er",
  "ah",
  "ahh",
  "hmm",
  "mm",
  "mmm",
]);
export const norm = (w: string) =>
  w
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}']/gu, "");

/** Shortest cut worth making (seconds); anything shorter isn't noticeable. */
const MIN_CUT = 0.12;

/**
 * Loudness of 16 kHz mono audio in 20 ms frames (RMS). Used to confirm that a pause really is
 * quiet — a laugh, music or a sound effect between words is not dead air.
 */
export function loudness(samples: Float32Array, rate = 16000, frame = 0.02): Float32Array {
  const n = Math.max(1, Math.round(rate * frame));
  const out = new Float32Array(Math.ceil(samples.length / n));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    const from = i * n,
      to = Math.min(samples.length, from + n);
    for (let j = from; j < to; j++) sum += samples[j]! * samples[j]!;
    out[i] = Math.sqrt(sum / Math.max(1, to - from));
  }
  return out;
}

/** Is [start, end) mostly quiet compared with the speech? */
function quiet(
  env: Float32Array | null,
  speech: number,
  start: number,
  stop: number,
  frame = 0.02,
) {
  if (!env || !(speech > 0)) return true;
  const a = Math.max(0, Math.floor(start / frame)),
    b = Math.min(env.length, Math.ceil(stop / frame));
  if (b <= a) return true;
  let loud = 0;
  for (let i = a; i < b; i++) if (env[i]! > speech * 0.35) loud++;
  return loud / (b - a) < 0.15;
}

/** Typical loudness while words are being said. */
function speechLevel(env: Float32Array, words: Word[], frame = 0.02) {
  const vals: number[] = [];
  for (const w of words)
    for (let i = Math.floor(w.start / frame); i < Math.ceil(w.end / frame) && i < env.length; i++)
      vals.push(env[i]!);
  if (!vals.length) return 0;
  vals.sort((x, y) => x - y);
  return vals[Math.floor(vals.length / 2)]!;
}

/** Split words into phrases at pauses and sentence ends. */
function phrases(words: Word[], gap = 0.35) {
  const out: { words: Word[]; start: number; end: number }[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (cur.length) out.push({ words: cur, start: cur[0]!.start, end: cur.at(-1)!.end });
    cur = [];
  };
  for (const w of words) {
    const prev = cur.at(-1);
    if (prev && (w.start - prev.end > gap || /[.!?…]["')\]]?$/.test(prev.text))) flush();
    cur.push(w);
  }
  flush();
  return out;
}

let seq = 0;
const cutId = () => `cut-${++seq}`;
const words2text = (ws: Word[]) => ws.map((w) => w.text).join(" ");

/**
 * Propose cuts for a clip `duration` seconds long whose speech is `words` (seconds from the
 * clip's start). `env` (from `loudness`) lets pauses be checked against the audio.
 */
export function findCuts(
  words: Word[],
  duration: number,
  opts: CutOptions = DEFAULT_CUT_OPTIONS,
  env: Float32Array | null = null,
): Cut[] {
  const ws = words
    .filter((w) => w.end > w.start && w.start < duration)
    .sort((a, b) => a.start - b.start);
  const cuts: Cut[] = [];
  const speech = env ? speechLevel(env, ws) : 0;
  const pad = Math.max(0, opts.padding);
  const add = (kind: CutKind, start: number, stop: number, text: string) => {
    const a = Math.max(0, start),
      b = Math.min(duration, stop);
    if (b - a >= MIN_CUT) cuts.push({ id: cutId(), kind, start: a, end: b, text });
  };

  // Retakes: a phrase restarted soon after with the same opening words — keep the last try.
  const retakeSpans: [number, number][] = [];
  if (opts.retakes) {
    const ps = phrases(ws);
    for (let i = 0; i < ps.length; i++) {
      const head = ps[i]!.words.map((w) => norm(w.text)).filter(Boolean);
      if (head.length < 2) continue;
      for (let j = i + 1; j <= i + 3 && j < ps.length; j++) {
        const next = ps[j]!.words.map((w) => norm(w.text)).filter(Boolean);
        const k = Math.min(3, head.length, next.length);
        if (k < 2 || ps[j]!.start - ps[i]!.start > 20) continue;
        if (head.slice(0, k).join(" ") !== next.slice(0, k).join(" ")) continue;
        const removed = ps.slice(i, j).flatMap((p) => p.words);
        add("retake", ps[i]!.start - pad / 2, ps[j]!.start - pad / 2, words2text(removed));
        retakeSpans.push([ps[i]!.start, ps[j]!.start]);
        i = j - 1; // continue after the cut
        break;
      }
    }
  }
  const inRetake = (a: number, b: number) =>
    retakeSpans.some(([x, y]) => a >= x - 0.05 && b <= y + 0.05);

  // Dead air: before the first word, between words, after the last.
  if (!ws.length) {
    if (quiet(env, speech, 0, duration)) add("silence", 0, duration, "No speech");
  } else {
    const gaps: [number, number][] = [[0, ws[0]!.start]];
    for (let i = 1; i < ws.length; i++) gaps.push([ws[i - 1]!.end, ws[i]!.start]);
    gaps.push([ws.at(-1)!.end, duration]);
    gaps.forEach(([a, b], i) => {
      const lead = i === 0,
        tail = i === gaps.length - 1;
      if (b - a < opts.minPause && !(lead || tail)) return;
      const s = lead ? 0 : a + pad,
        e = tail ? duration : b - pad;
      if (e - s < (lead || tail ? MIN_CUT : opts.minPause - 2 * pad) || inRetake(s, e)) return;
      if (!quiet(env, speech, s, e)) return;
      add("silence", s, e, lead ? "Before the first word" : tail ? "After the last word" : "Pause");
    });
  }

  // Fillers and stutters.
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i]!,
      prev = ws[i - 1],
      next = ws[i + 1];
    const n = norm(w.text);
    if (inRetake(w.start, w.end)) continue;
    const left = Math.max(prev?.end ?? 0, w.start - 0.04),
      right = Math.min(next?.start ?? duration, w.end + 0.04);
    if (opts.fillers && FILLERS.has(n)) add("filler", left, right, w.text);
    else if (opts.retakes && next && n && n === norm(next.text) && next.start - w.end < 0.6)
      add("repeat", left, Math.min(next.start, right), w.text);
  }
  cuts.sort((a, b) => a.start - b.start);
  // Two cuts with only a sliver of silence between them become one, so no tiny leftover clip
  // is left behind (e.g. the padding between a pause and the retake that follows it).
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!,
      b = cuts[i + 1]!;
    if (
      b.start > a.end &&
      b.start - a.end < SLIVER &&
      !ws.some((w) => w.end > a.end && w.start < b.start)
    )
      a.end = b.start;
  }
  return cuts;
}

/** Gaps between cuts shorter than this (seconds, with no words in them) are closed. */
const SLIVER = 0.25;

/** m:ss.s for cut lists. */
export const clock = (sec: number) => {
  const m = Math.floor(sec / 60),
    s = sec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
};

/**
 * Other tracks with media running while `c` plays, and whether each looks recorded together
 * with it (starts within a second of it) — those are ticked by default.
 */
export function companionTracks(s: Sequence, c: Item) {
  const out = new Map<TrackId, boolean>();
  for (const x of s.items) {
    if (x.id === c.id || x.track === c.track || isTitle(x)) continue;
    if (x.start < end(c) && end(x) > c.start)
      out.set(x.track, (out.get(x.track) ?? false) || Math.abs(x.start - c.start) <= s.fps);
  }
  return [...out].map(([track, synced]) => ({ track, synced }));
}

/** Total seconds the chosen cuts remove (overlaps counted once). */
export function removedSeconds(cuts: Pick<Cut, "start" | "end">[]) {
  return merge(cuts.map((c) => [c.start, c.end] as [number, number])).reduce(
    (t, [a, b]) => t + b - a,
    0,
  );
}

function merge(ranges: [number, number][]) {
  const sorted = ranges.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const r of sorted) {
    const last = out.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([...r]);
  }
  return out;
}

/** Keys and fades for the piece [from, to) of a clip (frames from the clip's start). */
function piece(
  c: Item,
  from: number,
  to: number,
  fps: number,
  first: boolean,
  last: boolean,
): Item {
  const [, tail] = splitKeys(c.keys, from, c.frames);
  const [keys] = splitKeys(from ? tail : c.keys, to - from, c.frames - from);
  const { transition, keys: _k, ...rest } = c;
  return {
    ...rest,
    ...(keys ? { keys } : {}),
    ...(first && transition ? { transition } : {}),
    id: first ? c.id : id(),
    sourceIn: c.sourceIn + from / fps,
    frames: to - from,
    fadeIn: first ? Math.min(c.fadeIn, to - from) : 0,
    fadeOut: last ? Math.min(c.fadeOut, to - from) : 0,
  };
}

/**
 * Remove `cuts` (seconds from the start of clip `targetId`) from the timeline, closing the
 * gaps. The clip becomes one piece per kept stretch. Media clips on the `alongside` tracks that
 * run during a cut are cut the same way (a separate mic, a screen recording) so they stay in
 * sync; clips on other tracks just move. Titles move with the timeline and are dropped if
 * wholly inside a cut.
 */
export function applyCuts(
  s: Sequence,
  targetId: string,
  cuts: Pick<Cut, "start" | "end">[],
  alongside: TrackId[] = [],
): { sequence: Sequence; removedFrames: number; pieces: number } {
  const c = s.items.find((x) => x.id === targetId);
  if (!c) throw new Error("The clip to cut is no longer in the sequence.");
  const fps = s.fps;
  // Cut ranges in timeline frames, inside the clip.
  const ranges = merge(
    cuts.map(
      (x) =>
        [
          Math.max(c.start, Math.round(c.start + x.start * fps)),
          Math.min(end(c), Math.round(c.start + x.end * fps)),
        ] as [number, number],
    ),
  ).filter(([a, b]) => b - a >= 2);
  if (!ranges.length) return { sequence: s, removedFrames: 0, pieces: 0 };
  // A timeline frame's new position once the ranges are removed.
  const map = (t: number) => {
    let shift = 0;
    for (const [a, b] of ranges) {
      if (t >= b) shift += b - a;
      else if (t > a) return a - shift;
    }
    return t - shift;
  };
  const touches = (x: Item) => ranges.some(([a, b]) => x.start < b && end(x) > a);
  const cutItem = (x: Item): Item[] => {
    const kept: [number, number][] = [];
    let t = x.start;
    for (const [a, b] of ranges) {
      if (b <= t || a >= end(x)) continue;
      if (a > t) kept.push([t, a]);
      t = Math.max(t, b);
    }
    if (t < end(x)) kept.push([t, end(x)]);
    return kept.map(([a, b], i) => ({
      ...piece(x, a - x.start, b - x.start, fps, i === 0, i === kept.length - 1),
      start: map(a),
    }));
  };
  const items: Item[] = [];
  let pieces = 0;
  for (const x of s.items) {
    if (x.id === c.id || (alongside.includes(x.track) && !isTitle(x) && touches(x))) {
      const parts = cutItem(x);
      if (x.id === c.id) pieces = parts.length;
      items.push(...parts);
    } else if (isTitle(x) && ranges.some(([a, b]) => x.start >= a && end(x) <= b)) {
      continue; // a title entirely inside a cut goes with it
    } else items.push({ ...x, start: map(x.start) });
  }
  if (items.length > 200)
    throw new Error(
      `These cuts would split the timeline into ${items.length} clips (limit 200). Untick some short cuts or raise the pause length.`,
    );
  const removedFrames = ranges.reduce((t, [a, b]) => t + b - a, 0);
  // Notes and markers move with the timeline; one inside a cut lands where the cut was, and a
  // range marker loses the frames that were cut from it.
  const notes = mapNotes(s.notes, map);
  const markers = mapMarkers(s.markers, map);
  return { sequence: cleanTransitions({ ...s, items, notes, markers }), removedFrames, pieces };
}
