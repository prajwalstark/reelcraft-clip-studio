// The meters of the mix being played: the program monitor publishes them when it prepares the
// sound, and the mixer shows the reading at the playhead.
import type { MixLevels } from "./media";
import type { Sequence, TrackId } from "./model";

export type Published = { sequence: Sequence; levels: MixLevels };
let current: Published | null = null;
const listeners = new Set<() => void>();

export function publishLevels(next: Published | null) {
  current = next;
  listeners.forEach((l) => l());
}
export const currentLevels = () => current;
export function onLevels(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Peak dBFS [left, right] at `seconds` (−Infinity for silence), or null without a reading. */
export function meterAt(
  levels: MixLevels,
  source: TrackId | "output",
  seconds: number,
): [number, number] | null {
  const peaks = source === "output" ? levels.output : levels.tracks.get(source);
  if (!peaks) return null;
  const i = Math.max(0, Math.min(peaks[0]!.length - 1, Math.floor(seconds / levels.step)));
  const db = (v: number) => (v > 0 ? 20 * Math.log10(v) : -Infinity);
  return [db(peaks[0]![i]!), db(peaks[1]![i]!)];
}

/** Highest peak dBFS over the whole mix. */
export function maxPeak(levels: MixLevels, source: TrackId | "output") {
  const peaks = source === "output" ? levels.output : levels.tracks.get(source);
  if (!peaks) return -Infinity;
  let max = 0;
  for (const ch of peaks) for (const v of ch) if (v > max) max = v;
  return max > 0 ? 20 * Math.log10(max) : -Infinity;
}
