// Small, downscaled frames for colour match. Decoding is bounded and abort-aware, like export.
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from "mediabunny";
import { bounded } from "@/lib/sequence/media";
import type { Pixels } from "./match";

/** Width the frames are measured at: plenty for a colour distribution, cheap to grade on CPU. */
export const SAMPLE_WIDTH = 128;
export const SAMPLE_COUNT = 6;

/** `n` times spread evenly across [start, end) (each the middle of an equal slice). */
export function sampleTimes(start: number, end: number, n = SAMPLE_COUNT): number[] {
  const d = Math.max(0, end - start);
  return Array.from({ length: n }, (_, i) => start + (d * (i + 0.5)) / n);
}

type Source = CanvasImageSource & { width: number; height: number };

/** Draw a picture small (optionally through a CSS filter) and read its pixels back. */
export function pixelsOf(image: Source, filter = "none"): Pixels {
  const w = Math.max(1, Math.min(SAMPLE_WIDTH, image.width));
  const h = Math.max(1, Math.round((image.height * w) / Math.max(1, image.width)));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is unavailable.");
  ctx.filter = filter;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

/**
 * Frames of a video file at `times` (seconds from the file's first frame). `filter` is a CSS
 * filter applied before measuring (the Shorts editor's basic adjustments).
 */
export async function sampleVideo(
  file: Blob,
  times: number[],
  signal: AbortSignal,
  filter?: string,
): Promise<Pixels[]> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await bounded(input.getPrimaryVideoTrack(), signal);
    if (!track || !(await bounded(track.canDecode(), signal)))
      throw new Error("This video can't be decoded in this browser.");
    const origin = await bounded(track.getFirstTimestamp(), signal);
    const sink = new CanvasSink(track, { width: SAMPLE_WIDTH, poolSize: 1 });
    const out: Pixels[] = [];
    for (const t of times) {
      const frame = await bounded(sink.getCanvas(origin + Math.max(0, t)), signal, 10_000);
      signal.throwIfAborted();
      if (frame) out.push(pixelsOf(frame.canvas as Source, filter));
    }
    if (!out.length) throw new Error("No decodable frames in that range.");
    return out;
  } finally {
    input.dispose();
  }
}

/** One still image (a reference photo or an image clip). */
export async function sampleImage(
  file: Blob,
  signal: AbortSignal,
  filter?: string,
): Promise<Pixels[]> {
  const bitmap = await bounded(createImageBitmap(file), signal);
  try {
    return [pixelsOf(bitmap, filter)];
  } finally {
    bitmap.close();
  }
}
