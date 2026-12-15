// Removed stretches inside a Shorts clip (from Smart cut), and the mapping between source time
// (the video file) and output time (the finished short). Every path that turns one into the
// other — preview, both exporters, audio fades, captions, templates — goes through here, so a
// cut is skipped everywhere in exactly the same way.
import type { Clip } from "./core";

/** Cuts shorter than this (seconds) are ignored; the clip always keeps at least MIN_KEEP. */
const MIN_CUT = 0.04;
const MIN_KEEP = 0.25;

const speedOf = (c: Pick<Clip, "speed">) =>
  typeof c.speed === "number" && Number.isFinite(c.speed) ? Math.min(2, Math.max(0.5, c.speed)) : 1;

/** The clip's removed stretches (source seconds), clamped to the clip, sorted and merged. */
export function cutsOf(c: Pick<Clip, "start" | "end" | "cuts">): [number, number][] {
  if (!Array.isArray(c.cuts) || !c.cuts.length) return [];
  const ranges = c.cuts
    .filter(
      (r): r is [number, number] =>
        Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]),
    )
    .map(
      ([a, b]) =>
        [Math.max(c.start, Math.min(a, b)), Math.min(c.end, Math.max(a, b))] as [number, number],
    )
    .filter(([a, b]) => b - a >= MIN_CUT)
    .sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const r of ranges) {
    const last = out.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  // Never cut the whole clip away.
  const removed = out.reduce((t, [a, b]) => t + b - a, 0);
  return c.end - c.start - removed < MIN_KEEP ? [] : out;
}

/** The stretches that play (source seconds), in order. */
export function keptRanges(c: Pick<Clip, "start" | "end" | "cuts">): [number, number][] {
  const out: [number, number][] = [];
  let t = c.start;
  for (const [a, b] of cutsOf(c)) {
    if (a > t) out.push([t, a]);
    t = b;
  }
  if (t < c.end) out.push([t, c.end]);
  return out;
}

/** Length of the finished short in seconds (cuts removed, speed applied). */
export function outputDuration(c: Pick<Clip, "start" | "end" | "cuts" | "speed">) {
  return keptRanges(c).reduce((t, [a, b]) => t + b - a, 0) / speedOf(c);
}

/** Output seconds at a source time. Inside a cut, the moment the cut starts. */
export function outputTime(c: Pick<Clip, "start" | "end" | "cuts" | "speed">, source: number) {
  const s = Math.min(c.end, Math.max(c.start, source));
  let removed = 0;
  for (const [a, b] of cutsOf(c)) {
    if (s >= b) removed += b - a;
    else if (s > a) removed += s - a;
  }
  return (s - c.start - removed) / speedOf(c);
}

/** Source time at an output time (clamped to the clip). */
export function sourceTime(c: Pick<Clip, "start" | "end" | "cuts" | "speed">, output: number) {
  let left = Math.max(0, output) * speedOf(c);
  const kept = keptRanges(c);
  for (const [a, b] of kept) {
    if (left < b - a) return a + left;
    left -= b - a;
  }
  return kept.at(-1)?.[1] ?? c.end;
}

/** The cut containing a source time, if any (playback jumps to its end). */
export function cutAt(
  c: Pick<Clip, "start" | "end" | "cuts">,
  source: number,
): [number, number] | null {
  return cutsOf(c).find(([a, b]) => source >= a && source < b) ?? null;
}
