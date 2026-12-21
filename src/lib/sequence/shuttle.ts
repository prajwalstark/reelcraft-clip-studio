// J/K/L shuttle: L plays forward and J backward, each press of the same key doubling the speed up
// to 8×; K stops. Holding K with J or L steps one frame, or plays at ¼ speed while held. Sound is
// heard from ½× to 4× in either direction (pitched, like tape); ¼× and 8× are silent.
import { type Sequence, end, totalFrames } from "./model";

export const SHUTTLE_MAX = 8;
export const SHUTTLE_SLOW = 0.25;
export type ShuttleKey = "j" | "k" | "l";

/** The speed after pressing J, K or L at `speed` (negative = backward, 0 = stopped). */
export function nextShuttle(speed: number, key: ShuttleKey): number {
  if (key === "k") return 0;
  if (key === "l") return speed >= 1 ? Math.min(speed * 2, SHUTTLE_MAX) : 1;
  return speed <= -1 ? Math.max(speed * 2, -SHUTTLE_MAX) : -1;
}

/** Whether the mix is played at this speed (½× to 4× either way). */
export const shuttleAudible = (speed: number) => {
  const a = Math.abs(speed);
  return a >= 0.5 && a <= 4;
};

/** A short readout such as "▶ 2×", "◀◀ 1×" or "▶ ¼×"; empty when stopped or at normal speed. */
export function shuttleLabel(speed: number) {
  if (speed === 0 || speed === 1) return "";
  const a = Math.abs(speed);
  const n = a === 0.25 ? "¼" : a === 0.5 ? "½" : String(a);
  return `${speed < 0 ? "◀◀" : "▶▶"} ${n}×`;
}

/**
 * Where playback is after `elapsed` seconds at `speed`, from `offset` seconds, in a sequence of
 * `frames` frames: the frame to show, and whether it ran off either end (it then stops on the
 * last frame going forward, or the first going backward).
 */
export function shuttleFrame(
  offset: number,
  elapsed: number,
  speed: number,
  fps: number,
  frames: number,
) {
  const seconds = offset + elapsed * speed;
  const last = Math.max(0, frames - 1);
  if (speed >= 0) {
    const f = Math.floor(seconds * fps + 1e-6);
    return f >= frames ? { frame: last, ended: true } : { frame: Math.max(0, f), ended: false };
  }
  // Backward, a frame shows until the playhead passes its start.
  if (seconds <= 0) return { frame: 0, ended: true };
  return { frame: Math.min(last, Math.ceil(seconds * fps - 1e-6) - 1), ended: false };
}

/** A copy of `data` in reverse order (for playing the mix backward). */
export function reversed(data: Float32Array) {
  const out = new Float32Array(data.length);
  for (let i = 0, j = data.length - 1; j >= 0; i++, j--) out[i] = data[j]!;
  return out;
}

/**
 * Every edit point on the timeline (sequence start, each clip's start and end), sorted, for
 * jumping between them with the up and down arrows.
 */
export function editPoints(s: Sequence) {
  const points = new Set<number>([0]);
  for (const c of s.items) {
    points.add(c.start);
    points.add(end(c));
  }
  const total = totalFrames(s);
  return [...points].filter((p) => p <= total).sort((a, b) => a - b);
}

/** The nearest edit point strictly before / after `frame`, clamped to the last frame. */
export function adjacentEdit(s: Sequence, frame: number, dir: -1 | 1) {
  const last = Math.max(0, totalFrames(s) - 1);
  const points = editPoints(s).map((p) => Math.min(p, last));
  const hit = dir < 0 ? points.filter((p) => p < frame).at(-1) : points.find((p) => p > frame);
  return hit;
}
