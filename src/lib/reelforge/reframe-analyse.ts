// Auto-reframe analysis in the browser: decode the clip a few times a second, find faces, people
// and objects with MediaPipe's on-device detectors (or just the visual-interest map), and locate
// scene cuts. Nothing is uploaded; only the detection models and their runtime are downloaded
// (once, then cached by the browser).
import { ALL_FORMATS, BlobSource, CanvasSink, Input, type WrappedCanvas } from "mediabunny";
import type { FaceDetector, ObjectDetector } from "@mediapipe/tasks-vision";
import { bounded } from "@/lib/sequence/media";
import {
  CUT_DISTANCE,
  histogram,
  histogramDistance,
  interestPoint,
  type Detection,
  type ReframeFollow,
  type ReframeSample,
} from "./reframe";

/** Must match the @mediapipe/tasks-vision version in package.json (checked by a test). */
export const MEDIAPIPE_VERSION = "1.2.3";
const WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
export const FACE_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
export const OBJECT_MODEL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite";
const MODEL_CACHE = "reelforge-models-v1";

/** At most this many analysed frames per clip (5 a second up to 3 minutes, fewer beyond). */
export const MAX_SAMPLES = 900;
const RATE = 5;
const SMALL = 96;
/** Detection input size (longer side): enough for faces in medium shots. */
const DETECT = 640;

const ANIMALS = new Set([
  "bird",
  "cat",
  "dog",
  "horse",
  "sheep",
  "cow",
  "elephant",
  "bear",
  "zebra",
  "giraffe",
]);
/** Things that are usually the setting rather than the subject. */
const SCENERY = new Set([
  "dining table",
  "chair",
  "couch",
  "bed",
  "bench",
  "potted plant",
  "tv",
  "refrigerator",
  "oven",
  "sink",
  "toilet",
  "microwave",
  "toaster",
  "traffic light",
  "fire hydrant",
  "stop sign",
  "parking meter",
  "vase",
  "clock",
  "book",
]);

interface Detectors {
  face: FaceDetector;
  object: ObjectDetector;
}
let detectors: Promise<Detectors> | null = null;

async function model(url: string, signal: AbortSignal) {
  let cache: Cache | undefined;
  try {
    cache = await caches.open(MODEL_CACHE);
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  } catch {
    /* Cache Storage unavailable (private window): download every time. */
  }
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Couldn't download the detection model (HTTP ${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  try {
    await cache?.put(
      url,
      new Response(bytes.slice(), { headers: { "content-type": "application/octet-stream" } }),
    );
  } catch {
    /* Out of storage: it still works this time. */
  }
  return bytes;
}

/** Load the face and object detectors once per page (later runs reuse them). */
function loadDetectors(signal: AbortSignal) {
  detectors ??= (async () => {
    const { FilesetResolver, FaceDetector, ObjectDetector } =
      await import("@mediapipe/tasks-vision");
    const [fileset, faceModel, objectModel] = await Promise.all([
      FilesetResolver.forVisionTasks(WASM),
      model(FACE_MODEL, signal),
      model(OBJECT_MODEL, signal),
    ]);
    // The CPU runs these small models quickly everywhere; the GPU path varies by browser.
    const [face, object] = await Promise.all([
      FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: faceModel, delegate: "CPU" },
        runningMode: "IMAGE",
        minDetectionConfidence: 0.6,
      }),
      ObjectDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: objectModel, delegate: "CPU" },
        runningMode: "IMAGE",
        scoreThreshold: 0.35,
        maxResults: 8,
      }),
    ]);
    return { face, object };
  })();
  // A failed or cancelled load is tried again next time.
  detectors.catch(() => {
    detectors = null;
  });
  return detectors;
}

const iou = (a: Detection, b: Detection) => {
  const x = Math.max(
    0,
    Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2),
  );
  const y = Math.max(
    0,
    Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2),
  );
  const i = x * y;
  return i / (a.w * a.h + b.w * b.h - i);
};
/** Keep the best of overlapping detections. */
function merge(found: Detection[]) {
  const kept: Detection[] = [];
  for (const d of [...found].sort((a, b) => b.score - a.score))
    if (!kept.some((k) => k.kind === d.kind && iou(k, d) > 0.35)) kept.push(d);
  return kept;
}

let cropCanvas: HTMLCanvasElement | undefined;

/**
 * Faces, people, animals and objects in a frame (source coordinates 0..1). The face model looks
 * at 128×128 pixels, so besides the whole frame it looks at overlapping squares of the frame's
 * height and of half its height, where faces in medium and wide shots are big enough to find.
 */
/** Overlapping squares of `size` covering a W×H frame (half a square apart). */
function tiles(W: number, H: number, size: number) {
  const out: { x: number; y: number; w: number; h: number }[] = [];
  const s = Math.round(size);
  if (s >= Math.max(W, H) * 0.85 || s < 48) return out;
  const along = (len: number) => {
    const n = Math.max(1, Math.ceil((len - s) / (s / 2)) + 1);
    return Array.from({ length: n }, (_, i) =>
      n === 1 ? (len - s) / 2 : ((len - s) * i) / (n - 1),
    );
  };
  for (const y of along(H))
    for (const x of along(W)) out.push({ x: Math.round(x), y: Math.round(y), w: s, h: s });
  return out;
}

function detect(d: Detectors, frame: HTMLCanvasElement | OffscreenCanvas): Detection[] {
  const W = frame.width,
    H = frame.height,
    side = Math.min(W, H);
  const found: Detection[] = [];
  const regions = [{ x: 0, y: 0, w: W, h: H }, ...tiles(W, H, side), ...tiles(W, H, side / 2)];
  // Created on first use: this module is also loaded during server rendering.
  const crop = (cropCanvas ??= document.createElement("canvas"));
  const ctx = crop.getContext("2d")!;
  for (const r of regions) {
    crop.width = r.w === r.h ? 256 : Math.round((256 * r.w) / Math.max(r.w, r.h));
    crop.height = r.w === r.h ? 256 : Math.round((256 * r.h) / Math.max(r.w, r.h));
    ctx.drawImage(frame, r.x, r.y, r.w, r.h, 0, 0, crop.width, crop.height);
    const sx = r.w / crop.width,
      sy = r.h / crop.height;
    for (const f of d.face.detect(crop).detections) {
      const b = f.boundingBox;
      if (!b) continue;
      found.push({
        kind: "face",
        x: (r.x + (b.originX + b.width / 2) * sx) / W,
        y: (r.y + (b.originY + b.height / 2) * sy) / H,
        w: (b.width * sx) / W,
        h: (b.height * sy) / H,
        score: f.categories[0]?.score ?? 0,
      });
    }
  }
  for (const o of d.object.detect(frame as HTMLCanvasElement).detections) {
    const b = o.boundingBox,
      name = o.categories[0]?.categoryName ?? "";
    if (!b || SCENERY.has(name)) continue;
    found.push({
      kind: name === "person" ? "person" : ANIMALS.has(name) ? "animal" : "object",
      x: (b.originX + b.width / 2) / W,
      y: (b.originY + b.height / 2) / H,
      w: b.width / W,
      h: b.height / H,
      score: o.categories[0]?.score ?? 0,
    });
  }
  return merge(found);
}

export interface ReframeAnalysis {
  samples: ReframeSample[];
  /** Source seconds where a new shot starts. */
  cuts: number[];
  /** The picture's size as displayed (rotation applied). */
  width: number;
  height: number;
}

/** Sample times between `start` and `end` (source seconds): 5 a second, fewer for long clips. */
export function sampleTimes(start: number, end: number) {
  const rate = Math.min(RATE, MAX_SAMPLES / Math.max(0.001, end - start));
  const n = Math.max(2, Math.floor((end - start) * rate) + 1);
  return Array.from({ length: n }, (_, i) => Math.min(end - 0.001, start + i / rate));
}

/**
 * Analyse `start`..`end` (source seconds) of `file`. With `follow: "subject"` the detectors run
 * on every sampled frame; the visual-interest point is always measured as the fallback.
 */
export async function analyseReframe(o: {
  file: File;
  start: number;
  end: number;
  follow: ReframeFollow;
  signal: AbortSignal;
  onProgress: (progress: number, detail: string) => void;
}): Promise<ReframeAnalysis> {
  const { signal } = o;
  const input = new Input({ source: new BlobSource(o.file), formats: ALL_FORMATS });
  const track = await bounded(input.getPrimaryVideoTrack(), signal);
  if (!track || !(await bounded(track.canDecode(), signal)))
    throw new Error("This browser can't decode the video track.");
  let found: Detectors | null = null;
  if (o.follow === "subject") {
    o.onProgress(0, "Loading the face and object detectors (about 20 MB the first time)…");
    found = await bounded(loadDetectors(signal), signal, 180000);
  }
  const times = sampleTimes(o.start, o.end);
  const small = document.createElement("canvas");
  const sctx = small.getContext("2d", { willReadFrequently: true })!;
  const width = await bounded(track.getDisplayWidth(), signal),
    height = await bounded(track.getDisplayHeight(), signal);
  small.width = width >= height ? SMALL : Math.max(8, Math.round((SMALL * width) / height));
  small.height = width >= height ? Math.max(8, Math.round((SMALL * height) / width)) : SMALL;
  const sink = new CanvasSink(track, {
    poolSize: 1,
    ...(width >= height
      ? { width: Math.min(DETECT, width) }
      : { height: Math.min(DETECT, height) }),
  });
  const samples: ReframeSample[] = [];
  const hists: Float32Array[] = [];
  let previous: { t: number; px: Uint8ClampedArray } | null = null;
  const frames = sink.canvasesAtTimestamps(times);
  try {
    for (let i = 0; i < times.length; i++) {
      const next = await bounded(frames.next(), signal);
      if (next.done) break;
      const t = times[i]!;
      const wrapped: WrappedCanvas | null = next.value;
      if (!wrapped) continue;
      sctx.drawImage(wrapped.canvas, 0, 0, small.width, small.height);
      const px = sctx.getImageData(0, 0, small.width, small.height).data;
      const hist = histogram(px);
      const cut =
        hists.length > 0 && histogramDistance(hists[hists.length - 1]!, hist) > CUT_DISTANCE;
      // Motion only means something between neighbouring frames of the same shot.
      const before = previous && !cut && t - previous.t < 0.5 ? previous.px : null;
      samples.push({
        t,
        detections: found ? detect(found, wrapped.canvas) : [],
        interest: interestPoint(px, small.width, small.height, before),
      });
      hists.push(hist);
      previous = { t, px };
      o.onProgress(
        (i + 1) / times.length,
        `Analysing ${Math.round(((i + 1) / times.length) * 100)}%…`,
      );
    }
  } finally {
    void frames.return(undefined).catch(() => {});
  }
  const cuts = await findCuts(track, samples, hists, signal);
  return { samples, cuts, width, height };
}

/**
 * Where each scene cut is, to within a frame: between two samples whose colours differ sharply,
 * halve the gap by decoding the frame in the middle until the change is pinned down.
 */
async function findCuts(
  track: ConstructorParameters<typeof CanvasSink>[0],
  samples: readonly ReframeSample[],
  hists: readonly Float32Array[],
  signal: AbortSignal,
) {
  const rough: number[] = [];
  for (let i = 1; i < hists.length; i++)
    if (histogramDistance(hists[i - 1]!, hists[i]!) > CUT_DISTANCE) rough.push(i);
  if (!rough.length) return [];
  const probe = new CanvasSink(track, { width: SMALL, poolSize: 0 });
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  const histAt = async (t: number) => {
    const w = await bounded(probe.getCanvas(t), signal);
    if (!w) return null;
    c.width = w.canvas.width;
    c.height = w.canvas.height;
    ctx.drawImage(w.canvas, 0, 0);
    return histogram(ctx.getImageData(0, 0, c.width, c.height).data);
  };
  const cuts: number[] = [];
  for (const i of rough.slice(0, 40)) {
    let lo = samples[i - 1]!.t,
      hi = samples[i]!.t;
    const a = hists[i - 1]!,
      b = hists[i]!;
    for (let step = 0; step < 6 && hi - lo > 1 / 60; step++) {
      const mid = (lo + hi) / 2;
      const h = await histAt(mid);
      if (!h) break;
      if (histogramDistance(h, a) <= histogramDistance(h, b)) lo = mid;
      else hi = mid;
    }
    cuts.push(Math.round(hi * 1000) / 1000);
  }
  return cuts;
}
