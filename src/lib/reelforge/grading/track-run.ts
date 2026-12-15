// Decoding for mask tracking: small frames of the source, in tracking order, fed to the
// tracker in track.ts. Bounded and abort-aware like export; backward tracking decodes short
// forward chunks and plays each one in reverse, so memory stays small.
import { ALL_FORMATS, BlobSource, CanvasSink, Input, type WrappedCanvas } from "mediabunny";
import { bounded } from "@/lib/sequence/media";
import { maskAt, type GradeMask } from "./mask";
import {
  FOLLOW_POSITION,
  startTracker,
  toGray,
  trackWidth,
  type Gray,
  type TrackFollow,
  type TrackPoint,
} from "./track";

/** Most frames one tracking run will look at; long stretches are sampled more sparsely. */
export const MAX_TRACK_FRAMES = 900;
const CHUNK = 48;

export interface TrackRequest {
  file: Blob;
  mask: GradeMask;
  /** Source seconds the mask is placed at, and where to track to (before it: backward). */
  from: number;
  to: number;
  /** Frames per second to sample at (the timeline's rate, or the source's). */
  rate: number;
  /** Also follow the subject's size and/or angle (position is always followed). */
  follow?: TrackFollow | undefined;
  signal: AbortSignal;
  onProgress?: ((fraction: number) => void) | undefined;
}
export interface TrackResult {
  points: TrackPoint[];
  /** Source time where the subject was lost, or null when it was followed to the end. */
  lost: number | null;
}

/** The sample times from `from` to `to` (inclusive), at most MAX_TRACK_FRAMES + 1. */
export function trackTimes(from: number, to: number, rate: number): number[] {
  const n = Math.max(1, Math.min(MAX_TRACK_FRAMES, Math.round(Math.abs(to - from) * rate)));
  return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
}

export async function trackMask(req: TrackRequest): Promise<TrackResult> {
  const { signal } = req;
  const input = new Input({ source: new BlobSource(req.file), formats: ALL_FORMATS });
  try {
    const track = await bounded(input.getPrimaryVideoTrack(), signal);
    if (!track || !(await bounded(track.canDecode(), signal)))
      throw new Error("This video can't be decoded in this browser.");
    const origin = await bounded(track.getFirstTimestamp(), signal);
    const follow = req.follow ?? FOLLOW_POSITION;
    const width = trackWidth(
      maskAt(req.mask, req.from),
      track.displayWidth,
      track.displayHeight,
      follow.scale || follow.rotate,
    );
    const sink = new CanvasSink(track, { width, poolSize: 2 });
    const scratch = document.createElement("canvas");
    const ctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas is unavailable.");
    const gray = (w: WrappedCanvas): Gray => {
      const c = w.canvas as HTMLCanvasElement;
      if (scratch.width !== c.width || scratch.height !== c.height) {
        scratch.width = c.width;
        scratch.height = c.height;
      }
      ctx.drawImage(c, 0, 0);
      return toGray(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
    };
    const times = trackTimes(req.from, req.to, req.rate);
    // Decode an ascending run of times; yields Grays in that order.
    async function* decode(ts: number[]) {
      const it = sink.canvasesAtTimestamps(ts.map((t) => origin + Math.max(0, t)));
      try {
        for (let i = 0; i < ts.length; i++) {
          const next = await bounded(it.next(), signal, 15_000);
          signal.throwIfAborted();
          if (next.done) return;
          if (next.value) yield { t: ts[i]!, g: gray(next.value) };
        }
      } finally {
        await it.return().catch(() => {});
      }
    }
    const backward = req.to < req.from;
    let tracker: ReturnType<typeof startTracker> | null = null;
    let done = 0;
    const feed = (t: number, g: Gray) => {
      done++;
      req.onProgress?.(done / times.length);
      if (!tracker) {
        tracker = startTracker(maskAt(req.mask, req.from), g, t, follow);
        return true;
      }
      return tracker.push(g, t);
    };
    if (!backward) {
      for await (const { t, g } of decode(times)) if (!feed(t, g)) break;
    } else {
      // Chunks from the start point backward, each decoded forward then fed in reverse.
      outer: for (let hi = 0; hi < times.length; hi += CHUNK) {
        const chunk = times.slice(hi, hi + CHUNK); // descending
        const frames: { t: number; g: Gray }[] = [];
        for await (const f of decode([...chunk].reverse())) frames.push(f);
        for (const { t, g } of frames.reverse()) if (!feed(t, g)) break outer;
      }
    }
    if (!tracker) throw new Error("No decodable frames at the playhead.");
    const tr = tracker as ReturnType<typeof startTracker>;
    return { points: tr.points, lost: tr.lost };
  } finally {
    input.dispose();
  }
}
