import { FrameEnhancer, enhancementActive } from "./enhancer";
import { lookRenderer } from "@/lib/reelforge/grading/gpu";
import { assertGradeRenderable, gradeJobFor } from "@/lib/reelforge/grading/job";
import { compositeOp, keyPixels } from "./compositing";
import { BLUR_SIGMA, blurPixels, sharpenPixels, vignetteStops } from "./effects";
import {
  ALL_FORMATS,
  Input,
  BlobSource,
  CanvasSink,
  VideoSampleSink,
  AudioBufferSink,
  CanvasSource,
  AudioBufferSource,
  Output,
  BufferTarget,
  Mp4OutputFormat,
  WebMOutputFormat,
  Quality,
  canEncodeVideo,
  canEncodeAudio,
} from "mediabunny";
import type { WrappedCanvas, WrappedAudioBuffer, VideoSample } from "mediabunny";
import {
  type Asset,
  type Sequence,
  type Item,
  id,
  MAX_SECONDS,
  assetOf,
  clipLevel,
  levelAt,
  visualItems,
  totalFrames,
  dimensions,
  trackOf,
  end,
  placement,
  transitionFrames,
  trackGains,
  trackHeard,
  TRACK_IDS,
  type TrackId,
} from "./model";
import { type Look, transitionLook } from "./transitions";
import { audible, propAt } from "./keyframes";
import { gainFactor } from "./loudness";
import { fxActive, processAudioFx } from "./audiofx";
import { encodeWav, type WavBits } from "./wav";
import { ensureFont, renderTitle, titleAnimAt } from "./titles";
import {
  type GifOptions,
  GifWriter,
  MAX_GIF_FRAMES,
  buildPalette,
  gifSize,
  gifTiming,
  indexPixels,
  paletteLookup,
} from "./gif";
export type Files = Map<string, File>;
export const RATE = 48000;
export function bounded<T>(promise: Promise<T>, signal: AbortSignal, ms = 30000): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => finish(() => reject(new DOMException("Operation canceled", "AbortError")));
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(new Error("Media operation timed out. Try another format or shorter source.")),
        ),
      ms,
    );
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      fn();
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    promise.then(
      (v) => finish(() => resolve(v)),
      (e) => finish(() => reject(e)),
    );
  });
}
export async function probe(file: File, signal: AbortSignal): Promise<Asset> {
  const base = {
    id: id(),
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
    peaks: [] as number[],
  };
  if (file.type.startsWith("image/")) {
    // createImageBitmap cannot be canceled; close even if cancellation wins the race.
    const task = createImageBitmap(file);
    task.then(
      (b) => {
        if (signal.aborted) b.close();
      },
      () => {},
    );
    const b = await bounded(task, signal);
    try {
      return {
        ...base,
        kind: "image",
        duration: MAX_SECONDS,
        origin: 0,
        width: b.width,
        height: b.height,
        hasAudio: false,
      };
    } finally {
      b.close();
    }
  }
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const dispose = () => input.dispose();
  signal.addEventListener("abort", dispose, { once: true });
  try {
    const video = await bounded(input.getPrimaryVideoTrack(), signal),
      audio = await bounded(input.getPrimaryAudioTrack(), signal);
    if (!video && !audio) throw new Error("No supported video or audio track found.");
    if (video && !(await bounded(video.canDecode(), signal)))
      throw new Error("This browser cannot decode this video codec. Convert it to H.264 first.");
    if (audio && !(await bounded(audio.canDecode(), signal)))
      throw new Error("This browser cannot decode the audio. Convert it to AAC or Opus first.");
    const origin = await bounded((video ?? audio)!.getFirstTimestamp(), signal);
    const duration =
      (await bounded(input.computeDuration(video ? [video] : [audio!]), signal)) - origin;
    if (!Number.isFinite(duration) || duration <= 0)
      throw new Error("Media has no finite duration.");
    const peaks: number[] = [];
    if (audio) {
      const sink = new AudioBufferSink(audio);
      const timestamps = Array.from({ length: 128 }, (_, i) => origin + (duration * i) / 128);
      const iterator = sink.buffersAtTimestamps(timestamps);
      try {
        for (let i = 0; i < timestamps.length; i++) {
          const next = await bounded(iterator.next(), signal);
          if (next.done) break;
          let peak = 0;
          if (next.value)
            for (let ch = 0; ch < next.value.buffer.numberOfChannels; ch++) {
              const samples = next.value.buffer.getChannelData(ch);
              for (let j = 0; j < samples.length; j++) peak = Math.max(peak, Math.abs(samples[j]!));
            }
          peaks.push(Math.min(1, peak));
        }
      } finally {
        void iterator.return().catch(() => {});
      }
    }
    return {
      ...base,
      kind: video ? "video" : "audio",
      duration,
      origin,
      width: video?.displayWidth ?? 0,
      height: video?.displayHeight ?? 0,
      hasAudio: !!audio,
      peaks,
    };
  } finally {
    signal.removeEventListener("abort", dispose);
    input.dispose();
  }
}

/**
 * Everything the mix (before output gain) depends on: when this changes, a loudness
 * measurement is out of date.
 */
export function mixSignature(s: Sequence) {
  return JSON.stringify([
    s.fps,
    totalFrames(s),
    s.tracks.map((t) => [trackHeard(s, t.id), t.gain, t.pan]),
    s.items
      .filter((c) => !c.title)
      .map((c) => [
        c.id,
        c.assetId,
        c.track,
        c.start,
        c.frames,
        c.sourceIn,
        c.volume,
        c.fadeIn,
        c.fadeOut,
        c.keys?.volume,
        c.audioFx,
        c.transition,
        s.items.find((x) => x.transition?.from === c.id)?.transition?.frames,
      ]),
  ]);
}
/**
 * Stereo mix at exact sequence timestamps, with the clip's level and its track's fader and
 * balance. Mono is duplicated; multichannel sources use their first two channels. With `local`,
 * `out` starts at sample `local.offset`; `unity` leaves out every gain (a clip gathered for its
 * effects, before its volume and fades are applied).
 */
export function mixPacket(
  out: Float32Array[],
  packet: WrappedAudioBuffer,
  s: Sequence,
  c: Item,
  origin: number,
  local?: { offset: number; unity?: boolean },
) {
  const offset = local?.offset ?? 0;
  const sourceStart = origin + c.sourceIn,
    timelineStart = c.start / s.fps;
  // Packet times are floats (0.064 s × 48 kHz = 3072.0000000001): snap near-integers so one
  // packet's end and the next one's start land on the same sample, never both writing it.
  const sample = (seconds: number) => Math.ceil(seconds * RATE - 1e-6);
  const first = Math.max(
    offset,
    sample(timelineStart),
    sample(timelineStart + packet.timestamp - sourceStart),
  );
  const last = Math.min(
    offset + out[0]!.length,
    sample(end(c) / s.fps),
    sample(timelineStart + packet.timestamp + packet.duration - sourceStart),
  );
  const channels = out.map((_, ch) =>
    packet.buffer.getChannelData(Math.min(ch, packet.buffer.numberOfChannels - 1)),
  );
  const gainAt = levelAt(s, c, true),
    unity = !!local?.unity,
    sides = unity ? [1, 1] : trackGains(s, c.track);
  for (let n = first; n < last; n++) {
    const p =
      (n / RATE - timelineStart + sourceStart - packet.timestamp) * packet.buffer.sampleRate;
    const i = Math.max(0, Math.floor(p)),
      f = p - i;
    if (i >= packet.buffer.length) continue;
    const gain = unity ? 1 : gainAt((n / RATE) * s.fps);
    for (let ch = 0; ch < out.length; ch++) {
      const data = channels[ch]!;
      out[ch]![n - offset]! +=
        (data[i]! * (1 - f) + data[Math.min(i + 1, data.length - 1)]! * f) * gain * sides[ch]!;
    }
  }
}
/**
 * How clip `c` is drawn at `frame` when it's half of a transition (the incoming clip, or the
 * outgoing one under it); null outside transitions.
 */
export function lookAt(s: Sequence, c: Item, frame: number, w: number, h: number): Look | null {
  const incoming = transitionFrames(s, c);
  if (incoming && frame < c.start + incoming)
    return transitionLook(
      c.transition!.kind,
      c.transition!.edge,
      "in",
      (frame - c.start) / incoming,
      w,
      h,
    );
  const next = s.items.find((x) => x.transition?.from === c.id && transitionFrames(s, x) > 0);
  if (next && frame >= next.start)
    return transitionLook(
      next.transition!.kind,
      next.transition!.edge,
      "out",
      (frame - next.start) / transitionFrames(s, next),
      w,
      h,
    );
  return null;
}
let filterBlur: boolean | undefined;
/** Does this browser's 2D canvas apply `filter: blur()`? (Safari's doesn't.) Checked once. */
function canvasBlur() {
  if (filterBlur !== undefined) return filterBlur;
  try {
    const a = document.createElement("canvas"),
      b = document.createElement("canvas");
    a.width = a.height = b.width = b.height = 3;
    const actx = a.getContext("2d"),
      bctx = b.getContext("2d", { willReadFrequently: true });
    if (!actx || !bctx || typeof bctx.filter !== "string") return (filterBlur = false);
    actx.fillStyle = "#fff";
    actx.fillRect(1, 1, 1, 1);
    bctx.filter = "blur(1px)";
    bctx.drawImage(a, 0, 0);
    filterBlur = bctx.getImageData(0, 0, 1, 1).data[3]! > 0;
  } catch {
    filterBlur = false;
  }
  return filterBlur;
}
/** How far ahead (seconds) playback may jump and still decode forward rather than seek. */
const LIVE_JUMP = 2;
export class MediaSession {
  private inputs = new Map<string, Input>();
  private pictures = new Map<string, ImageBitmap>();
  private sinks = new Map<string, CanvasSink>();
  private iterators = new Map<string, AsyncGenerator<WrappedCanvas | null, void, unknown>>();
  private closed = false;
  /**
   * The frames a sequential pass will draw, ascending, when it doesn't draw every frame from 0
   * (a GIF's range at its own frame rate). Each clip then decodes just these, in order.
   */
  plan: readonly number[] | undefined;
  /**
   * Set while the preview plays: each clip then keeps a decoder running forward from where it
   * started, instead of seeking back to a keyframe and decoding up to every frame shown (which,
   * for 4K or long-GOP files, can't keep up). Scrubbing and stepping still seek.
   */
  live = false;
  private liveDecoders = new Map<
    string,
    {
      asset: string;
      it: AsyncGenerator<VideoSample, void, unknown>;
      /** The newest decoded frame, still open. */
      current: VideoSample;
      /** That frame drawn at the monitor's size, and its timestamp (NaN before the first). */
      picture: HTMLCanvasElement;
      drawn: number;
    }
  >();
  private liveUsed = new Set<string>();
  private enhancer: FrameEnhancer | undefined;
  /** Scratch layer for grading one clip before compositing it. */
  private layer: HTMLCanvasElement | undefined;
  /** Scratch canvas for blurring a layer (padded copy, or a smaller copy on the CPU). */
  private blurScratch: HTMLCanvasElement | undefined;
  /** Scratch layer for keying, blurring or sharpening (and grading) one clip. */
  private keyLayer: HTMLCanvasElement | undefined;
  /** Scratch layer for tinting one clip during a dip transition. */
  private tintLayer: HTMLCanvasElement | undefined;
  prepareEnhancement(width: number, height: number) {
    if (enhancementActive(this.s.enhancement)) {
      this.enhancer ??= new FrameEnhancer();
      this.enhancer.checkSize(width, height);
    }
  }
  constructor(
    public s: Sequence,
    readonly files: Files,
    readonly signal: AbortSignal,
  ) {
    signal.addEventListener("abort", this.dispose, { once: true });
  }
  dispose = () => {
    if (this.closed) return;
    this.closed = true;
    this.enhancer?.dispose();
    this.signal.removeEventListener("abort", this.dispose);
    for (const input of this.inputs.values()) input.dispose();
    for (const b of this.pictures.values()) b.close();
    for (const it of this.iterators.values()) void it.return().catch(() => {});
    this.endLive();
    this.inputs.clear();
    this.pictures.clear();
    this.sinks.clear();
    this.iterators.clear();
  };
  private file(a: Asset) {
    this.signal.throwIfAborted();
    if (this.closed) throw new Error("Media session closed.");
    const f = this.files.get(a.id);
    if (!f) throw new Error(`Relink ${a.name} before playing or exporting.`);
    return f;
  }
  private input(a: Asset) {
    let input = this.inputs.get(a.id);
    if (!input) {
      input = new Input({ source: new BlobSource(this.file(a)), formats: ALL_FORMATS });
      this.inputs.set(a.id, input);
    }
    return input;
  }
  async draw(canvas: HTMLCanvasElement, frame: number, sequential = false) {
    this.signal.throwIfAborted();
    // Decoders of clips the last frame didn't show are done with.
    if (this.live) this.endLive(this.liveUsed);
    this.liveUsed = new Set();
    const s = this.s; // Keep one immutable edit snapshot throughout this asynchronous draw.
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is unavailable.");
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const c of visualItems(s, frame)) {
      const a = assetOf(s, c);
      let image: CanvasImageSource;
      // Title entrance/exit: extra opacity, offset (ems) and scale, plus partial text.
      const anim = c.title ? titleAnimAt(c.title, frame - c.start, c.frames, s.fps) : null;
      if (c.title) {
        // Render the text at the size it will be drawn (frame height × scale), so it's sharp.
        await bounded(ensureFont(c.title), this.signal);
        image = renderTitle(
          c.title,
          canvas.height * Math.max(0.1, propAt(c, "scale", frame)),
          anim?.reveal,
        );
      } else if (a.kind === "image") {
        let b = this.pictures.get(a.id);
        if (!b) {
          const task = createImageBitmap(this.file(a));
          task.then(
            (x) => {
              if (this.closed) x.close();
            },
            () => {},
          );
          b = await bounded(task, this.signal);
          this.pictures.set(a.id, b);
        }
        image = b;
      } else {
        const time = a.origin + c.sourceIn + (frame - c.start) / s.fps;
        if (this.live && !sequential) {
          // Playing in the preview: each clip has its own decoder running forward.
          image = await this.liveFrame(c, a, time, Math.max(canvas.width, canvas.height));
        } else {
          const key = sequential ? c.id : a.id;
          let sink = this.sinks.get(key);
          if (!sink) {
            const track = await bounded(this.input(a).getPrimaryVideoTrack(), this.signal);
            if (!track || !(await bounded(track.canDecode(), this.signal)))
              throw new Error(`Cannot decode ${a.name}.`);
            sink = new CanvasSink(track, {
              poolSize: 1,
              width: Math.min(
                a.width,
                Math.max(canvas.width, canvas.height) * (sequential ? 2 : 1),
              ),
            });
            this.sinks.set(key, sink);
          }
          let wrapped: WrappedCanvas | null | undefined;
          if (sequential) {
            let it = this.iterators.get(c.id);
            if (!it) {
              const times = this.plan
                ? this.plan
                    .filter((f) => f >= c.start && f < end(c))
                    .map((f) => a.origin + c.sourceIn + (f - c.start) / s.fps)
                : Array.from({ length: c.frames }, (_, i) => a.origin + c.sourceIn + i / s.fps);
              it = sink.canvasesAtTimestamps(times);
              this.iterators.set(c.id, it);
            }
            const next = await bounded(it.next(), this.signal);
            wrapped = next.done ? null : next.value;
          } else wrapped = await bounded(sink.getCanvas(time), this.signal);
          if (!wrapped) throw new Error(`No decoded frame in ${a.name} at the requested time.`);
          image = wrapped.canvas;
        }
      }
      this.signal.throwIfAborted();
      const look = lookAt(s, c, frame, canvas.width, canvas.height);
      if (look?.hidden) {
        await this.finishClip(c, frame, sequential);
        continue;
      }
      // Crop the source, then draw the visible part rotated about the clip's position.
      const pl = placement(s, c, frame, canvas.width, canvas.height);
      const { width: iw, height: ih } = image as { width: number; height: number };
      const src = {
        x: pl.crop.l * iw,
        y: pl.crop.t * ih,
        w: iw * (1 - pl.crop.l - pl.crop.r),
        h: ih * (1 - pl.crop.t - pl.crop.b),
      };
      const v = pl.visible;
      // Source time of this frame, for an animated grading mask.
      const job = gradeJobFor(c, c.sourceIn + (frame - c.start) / s.fps, !sequential);
      const renderer = job ? lookRenderer() : null;
      let picture: CanvasImageSource = image;
      const key = c.title ? undefined : c.key;
      const blur = propAt(c, "blur", frame),
        sharpen = propAt(c, "sharpen", frame),
        vignette = propAt(c, "vignette", frame);
      // Pixel work done on the CPU (key, blur, sharpen) reads the layer back.
      const cpu = !!key || sharpen > 0 || (blur > 0 && !canvasBlur());
      if ((job && renderer) || cpu || blur > 0 || vignette > 0) {
        // Key, grade and add effects to this clip alone on its own layer (the cropped picture,
        // at about its drawn size), then composite it, so none of it touches lower tracks showing
        // through. CPU work keeps the layer at most the frame's size.
        const cap = (cpu ? 1 : 2) * Math.max(canvas.width, canvas.height);
        const k = Math.min(1, cap / Math.max(v.w, v.h));
        const lw = Math.max(1, Math.round(v.w * k)),
          lh = Math.max(1, Math.round(v.h * k));
        // A layer that's read back every frame gets its own CPU-friendly canvas.
        const layer = cpu
          ? (this.keyLayer ??= document.createElement("canvas"))
          : (this.layer ??= document.createElement("canvas"));
        if (layer.width !== lw || layer.height !== lh) {
          layer.width = lw;
          layer.height = lh;
        }
        const lctx = layer.getContext("2d", { willReadFrequently: cpu })!;
        lctx.globalAlpha = 1;
        lctx.imageSmoothingEnabled = true;
        lctx.imageSmoothingQuality = "high";
        lctx.clearRect(0, 0, lw, lh);
        lctx.drawImage(image, src.x, src.y, src.w, src.h, 0, 0, lw, lh);
        if (key) {
          // The key reads the source's own colours, before any grade.
          const pixels = lctx.getImageData(0, 0, lw, lh);
          keyPixels(pixels.data, key);
          lctx.putImageData(pixels, 0, 0);
        }
        // The layer holds the cropped picture; a mask is placed on the whole (uncropped) one.
        const fw = Math.max(1e-3, 1 - pl.crop.l - pl.crop.r),
          fh = Math.max(1e-3, 1 - pl.crop.t - pl.crop.b);
        if (job && renderer)
          renderer.apply(lctx, job, 0, 0, lw, lh, {
            x: (-pl.crop.l / fw) * lw,
            y: (-pl.crop.t / fh) * lh,
            w: lw / fw,
            h: lh / fh,
          });
        // Blur is sized by the frame (a share of its height), whatever the clip's scale.
        if (blur > 0) this.blurLayer(lctx, blur * BLUR_SIGMA * canvas.height * k);
        if (sharpen > 0) {
          const pixels = lctx.getImageData(0, 0, lw, lh);
          sharpenPixels(pixels.data, lw, lh, sharpen);
          lctx.putImageData(pixels, 0, 0);
        }
        if (vignette > 0) {
          // Darken towards the picture's corners; transparent parts stay transparent.
          lctx.save();
          lctx.globalCompositeOperation = "source-atop";
          lctx.translate(lw / 2, lh / 2);
          lctx.scale(lw / 2, lh / 2);
          const g = lctx.createRadialGradient(0, 0, 0, 0, 0, Math.SQRT2);
          for (const [at, dark] of vignetteStops())
            g.addColorStop(at, `rgba(0,0,0,${(dark * vignette).toFixed(4)})`);
          lctx.fillStyle = g;
          lctx.fillRect(-1, -1, 2, 2);
          lctx.restore();
        }
        picture = layer;
        Object.assign(src, { x: 0, y: 0, w: lw, h: lh });
      }
      if (look?.tint) {
        // A dip covers the picture itself (not its transparent parts) with the colour.
        const tw = Math.max(1, Math.round(src.w)),
          th = Math.max(1, Math.round(src.h));
        this.tintLayer ??= document.createElement("canvas");
        const tl = this.tintLayer;
        if (tl.width !== tw || tl.height !== th) Object.assign(tl, { width: tw, height: th });
        const tctx = tl.getContext("2d")!;
        tctx.globalCompositeOperation = "source-over";
        tctx.globalAlpha = 1;
        tctx.clearRect(0, 0, tw, th);
        tctx.drawImage(picture, src.x, src.y, src.w, src.h, 0, 0, tw, th);
        tctx.globalCompositeOperation = "source-atop";
        tctx.globalAlpha = look.tint.alpha;
        tctx.fillStyle = look.tint.color;
        tctx.fillRect(0, 0, tw, th);
        tctx.globalCompositeOperation = "source-over";
        picture = tl;
        Object.assign(src, { x: 0, y: 0, w: tw, h: th });
      }
      ctx.save();
      ctx.globalAlpha = clipLevel(s, c, frame) * (anim?.alpha ?? 1) * (look?.alpha ?? 1);
      ctx.globalCompositeOperation = compositeOp(c.blend);
      if (look?.clip) {
        ctx.beginPath();
        if ("rect" in look.clip) ctx.rect(...look.clip.rect);
        else ctx.arc(...look.clip.circle, 0, 2 * Math.PI);
        ctx.clip();
      }
      if (look && (look.dx || look.dy || look.scale !== 1)) {
        // Transition motion: about the frame's centre.
        ctx.translate(canvas.width / 2 + look.dx, canvas.height / 2 + look.dy);
        ctx.scale(look.scale, look.scale);
        ctx.translate(-canvas.width / 2, -canvas.height / 2);
      }
      ctx.translate(pl.cx, pl.cy);
      if (pl.rad) ctx.rotate(pl.rad);
      if (anim && c.title) {
        // Offsets are in ems of the drawn text, along the title's own axes.
        const em = c.title.size * canvas.height * propAt(c, "scale", frame);
        ctx.translate(anim.dx * em, anim.dy * em);
        if (anim.scale !== 1) ctx.scale(anim.scale, anim.scale);
      }
      ctx.drawImage(picture, src.x, src.y, src.w, src.h, v.x, v.y, v.w, v.h);
      ctx.restore();
      await this.finishClip(c, frame, sequential);
    }
    ctx.globalAlpha = 1;
    if (enhancementActive(s.enhancement)) {
      this.enhancer ??= new FrameEnhancer();
      this.enhancer.apply(canvas, s.enhancement!);
    }
  }
  /**
   * Gaussian blur of a layer in place, `sigma` in layer pixels; the picture's edges repeat
   * rather than fade. Uses the browser's canvas blur filter where it has one (GPU, Chrome,
   * Edge and Firefox), else blurs a smaller copy on the CPU and scales it back up, which looks
   * the same for anything but the slightest blur and costs far less.
   */
  private blurLayer(lctx: CanvasRenderingContext2D, sigma: number) {
    const { width: lw, height: lh } = lctx.canvas;
    const scratch = (this.blurScratch ??= document.createElement("canvas"));
    if (canvasBlur()) {
      // Pad with the edge pixels stretched outwards, blur the padded copy back into the layer.
      const p = Math.ceil(3 * sigma) + 1;
      const pw = lw + 2 * p,
        ph = lh + 2 * p;
      if (scratch.width !== pw || scratch.height !== ph)
        Object.assign(scratch, { width: pw, height: ph });
      const pctx = scratch.getContext("2d")!;
      pctx.imageSmoothingEnabled = false;
      pctx.clearRect(0, 0, pw, ph);
      const c = lctx.canvas;
      pctx.drawImage(c, p, p);
      // Sides, then corners: each repeats the outermost row or column of pixels.
      pctx.drawImage(c, 0, 0, 1, lh, 0, p, p, lh);
      pctx.drawImage(c, lw - 1, 0, 1, lh, p + lw, p, p, lh);
      pctx.drawImage(c, 0, 0, lw, 1, p, 0, lw, p);
      pctx.drawImage(c, 0, lh - 1, lw, 1, p, p + lh, lw, p);
      pctx.drawImage(c, 0, 0, 1, 1, 0, 0, p, p);
      pctx.drawImage(c, lw - 1, 0, 1, 1, p + lw, 0, p, p);
      pctx.drawImage(c, 0, lh - 1, 1, 1, 0, p + lh, p, p);
      pctx.drawImage(c, lw - 1, lh - 1, 1, 1, p + lw, p + lh, p, p);
      lctx.save();
      lctx.globalAlpha = 1;
      lctx.globalCompositeOperation = "source-over";
      lctx.clearRect(0, 0, lw, lh);
      lctx.filter = `blur(${sigma.toFixed(3)}px)`;
      lctx.drawImage(scratch, -p, -p);
      lctx.restore();
      return;
    }
    const s = Math.min(1, 2 / sigma);
    if (s === 1) {
      const pixels = lctx.getImageData(0, 0, lw, lh);
      blurPixels(pixels.data, lw, lh, sigma);
      lctx.putImageData(pixels, 0, 0);
      return;
    }
    const sw = Math.max(1, Math.round(lw * s)),
      sh = Math.max(1, Math.round(lh * s));
    if (scratch.width !== sw || scratch.height !== sh)
      Object.assign(scratch, { width: sw, height: sh });
    const sctx = scratch.getContext("2d", { willReadFrequently: true })!;
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = "high";
    sctx.clearRect(0, 0, sw, sh);
    sctx.drawImage(lctx.canvas, 0, 0, sw, sh);
    const pixels = sctx.getImageData(0, 0, sw, sh);
    blurPixels(pixels.data, sw, sh, (sigma * sw) / lw);
    sctx.putImageData(pixels, 0, 0);
    lctx.save();
    lctx.globalAlpha = 1;
    lctx.globalCompositeOperation = "source-over";
    lctx.imageSmoothingEnabled = true;
    lctx.imageSmoothingQuality = "high";
    lctx.clearRect(0, 0, lw, lh);
    lctx.drawImage(scratch, 0, 0, sw, sh, 0, 0, lw, lh);
    lctx.restore();
  }
  /**
   * The clip's frame at `time` (seconds in its file), or the newest one decoded on the way there,
   * from its forward decoder: advanced past the frames in between, or started afresh when
   * playback went back or jumped ahead. Only the frame shown is converted to a picture, once and
   * at the monitor's size (`size` px on the longer side): converting a 4K frame costs far more
   * than decoding it, so frames skipped to keep up are closed unconverted.
   */
  private async liveFrame(c: Item, a: Asset, time: number, size: number) {
    this.liveUsed.add(c.id);
    let d = this.liveDecoders.get(c.id);
    if (
      d &&
      (d.asset !== a.id ||
        time < d.current.timestamp - 0.001 ||
        time > d.current.timestamp + LIVE_JUMP)
    ) {
      this.closeLive(c.id);
      d = undefined;
    }
    if (!d) {
      const track = await bounded(this.input(a).getPrimaryVideoTrack(), this.signal);
      if (!track || !(await bounded(track.canDecode(), this.signal)))
        throw new Error(`Cannot decode ${a.name}.`);
      const it = new VideoSampleSink(track).samples(time);
      const first = await bounded(it.next(), this.signal).catch((e: unknown) => {
        void it.return().catch(() => {});
        throw e;
      });
      if (first.done) throw new Error(`No decoded frame in ${a.name} at the requested time.`);
      d = {
        asset: a.id,
        it,
        current: first.value,
        picture: document.createElement("canvas"),
        drawn: NaN,
      };
      this.liveDecoders.set(c.id, d);
    }
    // Catch up to the playhead, but within about a frame's time: a computer that decodes slower
    // than real time then shows frames at the rate it can (seeking again once 2 s behind)
    // instead of decoding ever longer stretches between pictures.
    const budget = performance.now() + 1000 / this.s.fps;
    while (d.current.timestamp + d.current.duration <= time + 0.0005) {
      if (performance.now() > budget) break;
      const next = await bounded(d.it.next(), this.signal);
      // Past the file's last frame: keep showing it.
      if (next.done) break;
      d.current.close();
      d.current = next.value;
    }
    const f = d.current;
    if (d.drawn !== f.timestamp) {
      const [rw, rh] =
        f.rotation % 180 === 0
          ? [f.squarePixelWidth, f.squarePixelHeight]
          : [f.squarePixelHeight, f.squarePixelWidth];
      const k = Math.min(1, size / Math.max(rw, rh));
      const w = Math.max(1, Math.round(rw * k)),
        h = Math.max(1, Math.round(rh * k));
      const p = d.picture;
      if (p.width !== w || p.height !== h) Object.assign(p, { width: w, height: h });
      const ctx = p.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("Canvas is unavailable.");
      // One pass (rotation and flip applied), not the several halving passes of a still.
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "medium";
      f.drawWithFit(ctx, { fit: "fill" });
      d.drawn = f.timestamp;
    }
    return d.picture;
  }
  private closeLive(id: string) {
    const d = this.liveDecoders.get(id);
    if (!d) return;
    this.liveDecoders.delete(id);
    d.current.close();
    void d.it.return().catch(() => {});
  }
  /** Stop the forward decoders (playback stopped), or those of clips no longer on screen. */
  endLive(keep: ReadonlySet<string> = new Set()) {
    for (const id of [...this.liveDecoders.keys()]) if (!keep.has(id)) this.closeLive(id);
  }
  /** The last frame of the clip a sequential pass draws. */
  private lastFrame(c: Item) {
    if (!this.plan) return end(c) - 1;
    let last = -1;
    for (const f of this.plan) if (f >= c.start && f < end(c)) last = f;
    return last;
  }
  /** After a clip's last frame in a sequential (export) pass, release its decoder. */
  private async finishClip(c: Item, frame: number, sequential: boolean) {
    if (!sequential || frame !== this.lastFrame(c)) return;
    const iterator = this.iterators.get(c.id);
    if (iterator) await bounded(iterator.return(), this.signal);
    this.iterators.delete(c.id);
    this.sinks.delete(c.id);
  }
  /** Peak meters from the last mix: per track (after fader and balance) and the output. */
  levels: MixLevels | null = null;
  /**
   * The sequence's stereo mix at RATE, before the output gain and unclipped (what loudness is
   * measured on); null when nothing is audible. Tracks are mixed one at a time so each can be
   * metered.
   */
  async mix(
    progress: (value: number) => void = () => {},
  ): Promise<Float32Array<ArrayBuffer>[] | null> {
    const s = this.s;
    const clips = s.items.filter(
      (c) => assetOf(s, c).hasAudio && audible(c) && trackGains(s, c.track).some((g) => g > 0),
    );
    this.levels = null;
    if (!clips.length) return null;
    const length = Math.ceil((totalFrames(s) / s.fps) * RATE),
      out = [new Float32Array(length), new Float32Array(length)],
      blocks = Math.ceil(length / METER_BLOCK),
      tracks = new Map<TrackId, Float32Array[]>();
    const at = (frame: number) => Math.min(length, Math.ceil((frame / s.fps) * RATE));
    let done = 0;
    for (const t of TRACK_IDS) {
      const own = clips.filter((c) => c.track === t);
      if (!own.length) continue;
      const first = Math.min(...own.map((c) => at(c.start))),
        last = Math.max(...own.map((c) => at(end(c)))),
        bus = [new Float32Array(last - first), new Float32Array(last - first)];
      for (const c of own) {
        await this.mixClip(bus, c, first);
        progress(++done / clips.length);
      }
      const peaks = [new Float32Array(blocks), new Float32Array(blocks)];
      bus.forEach((data, ch) => {
        const target = out[ch]!,
          meter = peaks[ch]!;
        for (let i = 0; i < data.length; i++) {
          const v = data[i]!,
            n = first + i,
            b = (n / METER_BLOCK) | 0;
          target[n]! += v;
          if (Math.abs(v) > meter[b]!) meter[b] = Math.abs(v);
        }
      });
      tracks.set(t, peaks);
    }
    this.signal.throwIfAborted();
    this.levels = { step: METER_BLOCK / RATE, tracks, output: null };
    return out;
  }
  /** One clip into `bus` (which starts at sample `offset`), through its effects if it has any. */
  private async mixClip(bus: Float32Array[], c: Item, offset: number) {
    const s = this.s,
      a = assetOf(s, c),
      track = await bounded(this.input(a).getPrimaryAudioTrack(), this.signal);
    if (!track || !(await bounded(track.canDecode(), this.signal)))
      throw new Error(`Cannot decode audio in ${a.name}; export stopped to avoid losing sound.`);
    const iterator = new AudioBufferSink(track).buffers(
      a.origin + c.sourceIn,
      a.origin + c.sourceIn + c.frames / s.fps,
    );
    // A clip with effects is gathered on its own, processed, then mixed in with its volume.
    const fx = fxActive(c.audioFx) ? c.audioFx : null;
    const first = Math.ceil((c.start / s.fps) * RATE),
      last = Math.min(offset + bus[0]!.length, Math.ceil((end(c) / s.fps) * RATE)),
      clip = fx ? [0, 1].map(() => new Float32Array(Math.max(0, last - first))) : null;
    try {
      while (true) {
        const next = await bounded(iterator.next(), this.signal);
        if (next.done) break;
        if (clip) mixPacket(clip, next.value, s, c, a.origin, { offset: first, unity: true });
        else mixPacket(bus, next.value, s, c, a.origin, { offset });
      }
    } finally {
      void iterator.return().catch(() => {});
    }
    if (fx && clip) {
      processAudioFx(clip, fx, RATE);
      const gainAt = levelAt(s, c, true),
        sides = trackGains(s, c.track);
      for (let n = first; n < last; n++) {
        const gain = gainAt((n / RATE) * s.fps);
        if (gain)
          for (let ch = 0; ch < 2; ch++)
            bus[ch]![n - offset]! += clip[ch]![n - first]! * gain * sides[ch]!;
      }
    }
  }
  /** The mix as heard and exported: output gain applied, then clipped to full scale. */
  async audio(progress: (value: number) => void = () => {}): Promise<AudioBuffer | null> {
    const out = await this.mix(progress);
    if (!out) return null;
    const gain = gainFactor(this.s.outputGain ?? 0),
      length = out[0]!.length,
      output = [0, 1].map(() => new Float32Array(Math.ceil(length / METER_BLOCK)));
    const buffer = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: RATE });
    out.forEach((data, ch) => {
      const meter = output[ch]!;
      for (let i = 0; i < data.length; i++) {
        const v = data[i]! * gain,
          b = (i / METER_BLOCK) | 0;
        // The meter shows overs (above 0 dBFS) before they're clipped away.
        if (Math.abs(v) > meter[b]!) meter[b] = Math.abs(v);
        data[i] = Math.max(-1, Math.min(1, v));
      }
      buffer.copyToChannel(data, ch);
    });
    if (this.levels) this.levels.output = output;
    return buffer;
  }
}
/** Samples per meter reading (50 ms at 48 kHz). */
export const METER_BLOCK = 2400;
export interface MixLevels {
  /** Seconds per reading. */
  step: number;
  /** Peak (linear) per reading, [left, right], for each track with sound in the mix. */
  tracks: Map<TrackId, Float32Array[]>;
  /** The output after the output gain (before clipping), once `audio()` has run. */
  output: Float32Array[] | null;
}
export async function exportSequence(
  s: Sequence,
  files: Files,
  res: 720 | 1080 | 2160,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const frames = totalFrames(s);
  if (!frames) throw new Error("Add clips before exporting.");
  for (const c of s.items)
    if (!c.title && !files.has(c.assetId))
      throw new Error(`Relink ${assetOf(s, c).name} before exporting.`);
  // A clip's grade must be renderable before we start — never silently dropped.
  for (const c of s.items) assertGradeRenderable(assetOf(s, c).name, c);
  const session = new MediaSession(s, files, signal);
  let output: Output | undefined;
  try {
    progress("Checking export support…");
    const needsAudio = s.items.some(
      (c) => assetOf(s, c).hasAudio && audible(c) && trackGains(s, c.track).some((g) => g > 0),
    );
    const size = dimensions(s, res),
      quality = new Quality({ bitrate: res === 2160 ? 32e6 : res === 1080 ? 8e6 : 4e6 }),
      audioQuality = new Quality({ bitrate: 128e3 });
    const supported = async (v: "avc" | "vp9", a: "aac" | "opus") =>
      (await bounded(canEncodeVideo(v, { ...size, frameRate: s.fps, quality }), signal)) &&
      (!needsAudio ||
        (await bounded(
          canEncodeAudio(a, { numberOfChannels: 2, sampleRate: RATE, quality: audioQuality }),
          signal,
        )));
    const mp4 = await supported("avc", "aac");
    if (!mp4 && !(await supported("vp9", "opus")))
      throw new Error(
        `This browser cannot encode ${size.width}×${size.height} at ${s.fps} fps with the required audio. Choose a lower resolution or try Chrome/Edge. No lower-resolution file was substituted.`,
      );
    session.prepareEnhancement(size.width, size.height);
    progress("Mixing audio…");
    const audio = await session.audio((p) => progress(`Mixing audio ${Math.round(p * 100)}%`));
    const canvas = document.createElement("canvas");
    Object.assign(canvas, size);
    const target = new BufferTarget();
    output = new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target });
    const video = new CanvasSource(canvas, { codec: mp4 ? "avc" : "vp9", quality });
    output.addVideoTrack(video, { frameRate: s.fps });
    const sound = audio
      ? new AudioBufferSource({ codec: mp4 ? "aac" : "opus", quality: audioQuality })
      : null;
    if (sound) output.addAudioTrack(sound);
    await bounded(output.start(), signal);
    for (let frame = 0; frame < frames; frame++) {
      signal.throwIfAborted();
      await session.draw(canvas, frame, true);
      await bounded(video.add(frame / s.fps, 1 / s.fps), signal);
      if (sound && audio && frame % s.fps === 0) {
        const start = (frame / s.fps) * RATE,
          len = Math.min(RATE, audio.length - start);
        const chunk = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: RATE });
        for (let ch = 0; ch < 2; ch++)
          chunk.copyToChannel(audio.getChannelData(ch).subarray(start, start + len), ch);
        await bounded(sound.add(chunk), signal);
      }
      if (frame % 12 === 0)
        progress(`Encoding ${mp4 ? "MP4" : "WebM"} ${Math.round(((frame + 1) / frames) * 100)}%`);
    }
    video.close();
    sound?.close();
    progress("Finalizing file…");
    await bounded(output.finalize(), signal, 60000);
    signal.throwIfAborted();
    if (!target.buffer) throw new Error("Encoder returned an empty file.");
    return {
      blob: new Blob([target.buffer], { type: mp4 ? "video/mp4" : "video/webm" }),
      extension: mp4 ? "mp4" : "webm",
      width: size.width,
      height: size.height,
    };
  } finally {
    session.dispose();
    if (output && output.state !== "finalized") void output.cancel().catch(() => {});
  }
}
/**
 * The sequence's mix as a 48 kHz stereo WAV: the same sound as the preview and video exports
 * (clip volumes, effects, track mixer and output gain). Only clips that are heard need their
 * files. `peak` is the highest sample before any clipping, in dBFS.
 */
export async function exportWav(
  s: Sequence,
  files: Files,
  bits: WavBits,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const frames = totalFrames(s);
  if (!frames) throw new Error("Add clips before exporting.");
  const heard = s.items.filter(
    (c) => assetOf(s, c).hasAudio && audible(c) && trackGains(s, c.track).some((g) => g > 0),
  );
  if (!heard.length)
    throw new Error(
      "Nothing to export: no clip with sound is heard. Check the clips' volume and the tracks' mute, solo and faders.",
    );
  for (const c of heard)
    if (!files.has(c.assetId)) throw new Error(`Relink ${assetOf(s, c).name} before exporting.`);
  const session = new MediaSession(s, files, signal);
  try {
    progress("Mixing audio…");
    const mix = await session.mix((p) => progress(`Mixing audio ${Math.round(p * 100)}%`));
    signal.throwIfAborted();
    if (!mix) throw new Error("The mix came back empty; nothing was exported.");
    const gain = gainFactor(s.outputGain ?? 0);
    let peak = 0;
    for (const data of mix)
      for (let i = 0; i < data.length; i++) {
        const v = data[i]! * gain;
        data[i] = v;
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
    progress("Writing WAV…");
    const bytes = encodeWav(mix, RATE, bits, { title: s.name });
    signal.throwIfAborted();
    return {
      blob: new Blob([bytes], { type: "audio/wav" }),
      seconds: mix[0]!.length / RATE,
      peak: peak > 0 ? 20 * Math.log10(peak) : -Infinity,
    };
  } finally {
    session.dispose();
  }
}
/** The picture clips seen between `start` and `stop` must be linked, and their grades renderable. */
function assertPictures(s: Sequence, files: Files, start: number, stop: number) {
  for (const c of s.items) {
    if (c.title || assetOf(s, c).kind === "audio" || end(c) <= start || c.start >= stop) continue;
    if (!files.has(c.assetId)) throw new Error(`Relink ${assetOf(s, c).name} before exporting.`);
    assertGradeRenderable(assetOf(s, c).name, c);
  }
}

/** Frames sampled to choose a GIF's palette. */
const PALETTE_SAMPLES = 12;

/**
 * An animated GIF of the sequence (or its In/Out range) from the same renderer as video exports.
 * A first pass draws frames spread over the range to choose one palette; the second draws every
 * GIF frame in order, each clip decoding just the frames it needs.
 */
export async function exportGif(
  s: Sequence,
  files: Files,
  opts: GifOptions,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const t = gifTiming(s, opts);
  if (!t.frames.length)
    throw new Error(
      opts.range === "marks" ? "The In/Out range is empty." : "Add clips before exporting.",
    );
  if (t.frames.length > MAX_GIF_FRAMES)
    throw new Error(
      `That's ${t.frames.length} GIF frames; the limit is ${MAX_GIF_FRAMES}. Mark a shorter In/Out range or choose a lower frame rate.`,
    );
  assertPictures(s, files, t.start, t.stop);
  const { width, height } = gifSize(s, opts.size);
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is unavailable.");
  const session = new MediaSession(s, files, signal);
  try {
    session.prepareEnhancement(width, height);
    const samples: Uint8ClampedArray[] = [];
    const n = Math.min(PALETTE_SAMPLES, t.frames.length);
    for (let i = 0; i < n; i++) {
      progress(`Choosing colours ${Math.round(((i + 1) / n) * 100)}%`);
      const f = t.frames[Math.floor(((i + 0.5) * t.frames.length) / n)]!;
      await session.draw(canvas, f);
      samples.push(ctx.getImageData(0, 0, width, height).data);
    }
    const palette = buildPalette(samples);
    const lut = paletteLookup(palette);
    const writer = new GifWriter(width, height, palette, opts.loop);
    session.plan = t.frames;
    for (let i = 0; i < t.frames.length; i++) {
      signal.throwIfAborted();
      await session.draw(canvas, t.frames[i]!, true);
      const px = ctx.getImageData(0, 0, width, height).data;
      writer.add(indexPixels(px, width, height, lut, opts.dither), t.delays[i]!);
      if (i % 6 === 0) progress(`Encoding GIF ${Math.round(((i + 1) / t.frames.length) * 100)}%`);
    }
    signal.throwIfAborted();
    const blob = new Blob([writer.finish()], { type: "image/gif" });
    return { blob, width, height, frames: t.frames.length, seconds: t.seconds, fps: t.fps };
  } finally {
    session.dispose();
  }
}

/** One frame of the sequence as a PNG at the export resolution. */
export async function exportFrame(
  s: Sequence,
  files: Files,
  frame: number,
  res: 720 | 1080 | 2160,
  signal: AbortSignal,
) {
  if (!totalFrames(s)) throw new Error("Add clips before exporting.");
  assertPictures(s, files, frame, frame + 1);
  const { width, height } = dimensions(s, res);
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  const session = new MediaSession(s, files, signal);
  try {
    session.prepareEnhancement(width, height);
    await session.draw(canvas, frame);
    const blob = await bounded(
      new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png")),
      signal,
    );
    if (!blob) throw new Error("The browser couldn't encode the PNG.");
    return { blob, width, height };
  } finally {
    session.dispose();
  }
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
