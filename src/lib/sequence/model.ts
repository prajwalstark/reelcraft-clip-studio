import type { GradeSettings } from "@/lib/reelforge/core";
import { readGradable } from "@/lib/reelforge/grading/job";
import type { ColorGrade } from "@/lib/reelforge/grading/primaries";
import { type Enhancement, validEnhancement } from "./enhancer";
import { DEFAULT_TITLE, type Title, readTitle, titleLayout, titleName } from "./titles";
import { type Note, mapNotes, readNotes } from "./notes";
import { type Marker, mapMarkers, markerEnd, readMarkers } from "./markers";
import { type Edge, type TransitionKind, readTransitionStyle } from "./transitions";
import { type BlendMode, type ChromaKey, readBlend, readKey } from "./compositing";
import { EFFECTS } from "./effects";
import { MAX_OUTPUT_GAIN } from "./loudness";
import { type AudioFx, readAudioFx } from "./audiofx";
import {
  MAX_CROP,
  type Keyframes,
  normalizeKeys,
  propAt,
  readKeyframes,
  scaleKeys,
  splitKeys,
} from "./keyframes";
export const MAX_SECONDS = 180;
export const TRACK_IDS = ["V1", "V2", "V3", "A1", "A2", "A3"] as const;
export type TrackId = (typeof TRACK_IDS)[number];
export interface Asset {
  id: string;
  name: string;
  size: number;
  lastModified: number;
  /** "title" only for the stand-in source of a text layer (never stored in `assets`). */
  kind: "video" | "audio" | "image" | "title";
  duration: number;
  origin: number;
  width: number;
  height: number;
  hasAudio: boolean;
  peaks: number[];
  /** Source In mark (seconds) for three-point edits; absent = the start of the media. */
  markIn?: number | undefined;
  /** Source Out mark: where the marked range ends (seconds, exclusive); absent = the end. */
  markOut?: number | undefined;
}
export interface Track {
  id: TrackId;
  locked: boolean;
  muted: boolean;
  hidden: boolean;
  /** Mixer fader for the track's sound, dB (MIN_FADER = silent, up to MAX_FADER; absent = 0). */
  gain?: number | undefined;
  /** Stereo balance, −1 (left) … 1 (right); absent = centre. */
  pan?: number | undefined;
  /** While any track is soloed, only soloed tracks are heard. */
  solo?: boolean | undefined;
}
export const MIN_FADER = -60;
export const MAX_FADER = 12;
/** Whether the track's sound reaches the mix (not muted, and soloed if anything is). */
export const trackHeard = (s: Sequence, t: TrackId) => {
  const track = trackOf(s, t);
  return !track.muted && (track.solo || !s.tracks.some((x) => x.solo));
};
/**
 * Left and right gains for a track's sound: fader × balance. The balance never boosts: centre is
 * unity, and turning one way fades the other side out (constant power, −3 dB at half way).
 */
export function trackGains(s: Sequence, t: TrackId): [number, number] {
  if (!trackHeard(s, t)) return [0, 0];
  const track = trackOf(s, t),
    gain = track.gain ?? 0;
  if (gain <= MIN_FADER) return [0, 0];
  const level = 10 ** (gain / 20),
    angle = (((track.pan ?? 0) + 1) * Math.PI) / 4;
  return [
    level * Math.min(1, Math.SQRT2 * Math.cos(angle)),
    level * Math.min(1, Math.SQRT2 * Math.sin(angle)),
  ];
}
/** Change a track's mixer settings (clamped; defaults are dropped so projects stay tidy). */
export function setTrackMix(
  s: Sequence,
  t: TrackId,
  patch: Partial<Pick<Track, "gain" | "pan" | "solo">>,
): Sequence {
  return {
    ...s,
    tracks: s.tracks.map((x) => (x.id === t ? cleanTrack({ ...x, ...patch }) : x)),
  };
}
function cleanTrack(t: Track): Track {
  const out: Track = { id: t.id, locked: t.locked, muted: t.muted, hidden: t.hidden };
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (num(t.gain) && t.gain !== 0)
    out.gain = Math.round(Math.min(MAX_FADER, Math.max(MIN_FADER, t.gain!)) * 10) / 10;
  if (num(t.pan) && t.pan !== 0)
    out.pan = Math.round(Math.min(1, Math.max(-1, t.pan!)) * 100) / 100;
  if (t.solo === true) out.solo = true;
  return out;
}
export interface Item {
  id: string;
  assetId: string;
  track: TrackId;
  start: number;
  frames: number;
  sourceIn: number;
  volume: number;
  opacity: number;
  x: number;
  y: number;
  scale: number;
  fit: "contain" | "cover";
  fadeIn: number;
  fadeOut: number;
  /** A transition from the clip `from` that this clip overlaps by `frames` (cross dissolve by default). */
  transition?: { from: string; frames: number; kind?: TransitionKind; edge?: Edge };
  /** Resolve-style wheels/curves for this clip (shared with the Shorts editor). */
  colorGrade?: ColorGrade | undefined;
  /** Imported look (LUT/CDL) by library id, mixed at `intensity`. */
  grade?: GradeSettings | undefined;
  /** Degrees clockwise about the clip's position (x, y). Absent = 0. */
  rotation?: number | undefined;
  /** Share of the picture trimmed from each edge (0…0.9; left+right and top+bottom ≤ 0.9). */
  cropLeft?: number | undefined;
  cropRight?: number | undefined;
  cropTop?: number | undefined;
  cropBottom?: number | undefined;
  /** A text layer: present on title clips, whose `assetId` is "". */
  title?: Title | undefined;
  /** Keyframed position, scale, rotation, crop, opacity and volume (offsets from `start`). */
  keys?: Keyframes | undefined;
  /** Picture effects, 0…1 (absent = 0); keyframeable. See effects.ts. */
  blur?: number | undefined;
  sharpen?: number | undefined;
  vignette?: number | undefined;
  /** How the clip combines with the tracks under it. Absent = Normal. */
  blend?: BlendMode | undefined;
  /** Chroma key (green / blue screen): this colour becomes transparent. */
  key?: ChromaKey | undefined;
  /** EQ, noise gate and compressor on the clip's sound (clips with audio only). */
  audioFx?: AudioFx | undefined;
}
/** Optional transform fields, all 0 by default. */
export const EXTRA_TRANSFORM = [
  "rotation",
  "cropLeft",
  "cropRight",
  "cropTop",
  "cropBottom",
] as const;
export interface Sequence {
  format: "reelcraft-sequence";
  version: 1;
  name: string;
  fps: 24 | 30;
  aspect: "16:9" | "9:16" | "1:1";
  assets: Asset[];
  tracks: Track[];
  items: Item[];
  enhancement?: Enhancement;
  /** Notes pinned to moments of the timeline. */
  notes?: Note[] | undefined;
  /** Named, coloured timeline markers (points or ranges). */
  markers?: Marker[] | undefined;
  /** The brand kit (kept in this browser) new titles and captions use. */
  brandKitId?: string | undefined;
  /** Gain on the whole mix in dB (±24; absent = 0), e.g. set by loudness normalization. */
  outputGain?: number | undefined;
  /** Timeline In mark (frame) for three-point edits, lift and extract. */
  markIn?: number | undefined;
  /** Timeline Out mark: the last frame of the marked range (inclusive). */
  markOut?: number | undefined;
  /** Tracks that Insert and Overwrite put video/images and audio on (default V1, A1). */
  targets?: { video?: TrackId | undefined; audio?: TrackId | undefined } | undefined;
}
export const id = () => crypto.randomUUID();
export const fresh = (): Sequence => ({
  format: "reelcraft-sequence",
  version: 1,
  name: "Untitled sequence",
  fps: 30,
  aspect: "16:9",
  assets: [],
  items: [],
  tracks: TRACK_IDS.map((id) => ({ id, locked: false, muted: false, hidden: false })),
});
export const end = (c: Item) => c.start + c.frames;
export const totalFrames = (s: Sequence) => Math.max(0, ...s.items.map(end));
export const videoTrack = (t: TrackId) => t.startsWith("V");
export const trackOf = (s: Sequence, t: TrackId) => s.tracks.find((x) => x.id === t)!;
export const isTitle = (c: Item) => !!c.title;
/** The clip's source; a title gets a stand-in (no file, no audio, any length). */
export const assetOf = (s: Sequence, c: Item): Asset =>
  c.title
    ? {
        id: "",
        name: titleName(c.title),
        kind: "title",
        size: 0,
        lastModified: 0,
        duration: MAX_SECONDS,
        origin: 0,
        width: 0,
        height: 0,
        hasAudio: false,
        peaks: [],
      }
    : s.assets.find((a) => a.id === c.assetId)!;
/** Stills (images, titles) can be any length and have no source timing. */
const still = (a: Asset) => a.kind === "image" || a.kind === "title";
export const dimensions = (s: Sequence, res: 360 | 720 | 1080 | 2160) =>
  s.aspect === "9:16"
    ? { width: res, height: (res / 9) * 16 }
    : s.aspect === "1:1"
      ? { width: res, height: res }
      : { width: (res / 9) * 16, height: res };
export const compatible = (a: Asset, t: TrackId) =>
  videoTrack(t) ? a.kind !== "audio" : a.hasAudio;
export function assertEditable(s: Sequence, t: TrackId) {
  if (trackOf(s, t)?.locked) throw new Error(`${t} is locked.`);
}
export function transitionFrames(s: Sequence, c: Item) {
  const p = s.items.find((x) => x.id === c.transition?.from);
  return p &&
    p.track === c.track &&
    p.start < c.start &&
    c.transition &&
    Math.abs(end(p) - c.start - c.transition.frames) < 0.01
    ? Math.min(c.transition.frames, c.frames, p.frames)
    : 0;
}
export function cleanTransitions(s: Sequence): Sequence {
  return {
    ...s,
    items: s.items.map((c) => {
      if (!c.transition || transitionFrames(s, c)) return c;
      const { transition, ...rest } = c;
      return rest;
    }),
  };
}
export function addItem(s: Sequence, assetId: string, track: TrackId, start: number): Sequence {
  if (s.items.length >= 200) throw new Error("Limit: 200 clips per sequence.");
  const a = s.assets.find((x) => x.id === assetId);
  if (!a) throw new Error("Media not found.");
  assertEditable(s, track);
  if (!compatible(a, track))
    throw new Error(
      videoTrack(track)
        ? "Video tracks accept videos and images."
        : "Audio tracks require a file with audio.",
    );
  const at = Math.max(0, Math.round(start)),
    frames = Math.min(
      Math.floor((a.kind === "image" ? 5 : a.duration) * s.fps),
      MAX_SECONDS * s.fps - at,
    );
  if (frames < 1) throw new Error(`Sequence limit: ${MAX_SECONDS} seconds.`);
  return {
    ...s,
    items: [
      ...s.items,
      {
        id: id(),
        assetId,
        track,
        start: at,
        frames,
        sourceIn: 0,
        volume: 1,
        opacity: 1,
        x: 0.5,
        y: 0.5,
        scale: 1,
        fit: "contain",
        fadeIn: 0,
        fadeOut: 0,
      },
    ],
  };
}
/**
 * Add a title at `start` (frames) for five seconds. Without a track it goes on the highest
 * unlocked video track that is free for that span (V3, then V2, then V1).
 */
export function addTitle(
  s: Sequence,
  start: number,
  options: { track?: TrackId; title?: Partial<Title>; x?: number; y?: number } = {},
): Sequence {
  if (s.items.length >= 200) throw new Error("Limit: 200 clips per sequence.");
  const at = Math.max(0, Math.round(start));
  const frames = Math.min(5 * s.fps, MAX_SECONDS * s.fps - at);
  if (frames < 1) throw new Error(`Sequence limit: ${MAX_SECONDS} seconds.`);
  const free = (t: TrackId) =>
    !trackOf(s, t).locked &&
    !s.items.some((c) => c.track === t && c.start < at + frames && end(c) > at);
  const track =
    options.track ??
    (["V3", "V2", "V1"] as const).find(free) ??
    (["V3", "V2", "V1"] as const).find((t) => !trackOf(s, t).locked);
  if (!track) throw new Error("Unlock a video track to add a title.");
  if (!videoTrack(track)) throw new Error("Titles go on video tracks.");
  assertEditable(s, track);
  const title = readTitle({ ...DEFAULT_TITLE, ...options.title })!;
  return {
    ...s,
    items: [
      ...s.items,
      {
        id: id(),
        assetId: "",
        track,
        start: at,
        frames,
        sourceIn: 0,
        volume: 1,
        opacity: 1,
        x: options.x ?? 0.5,
        y: options.y ?? 0.5,
        scale: 1,
        fit: "contain",
        fadeIn: 0,
        fadeOut: 0,
        title,
      },
    ],
  };
}
export function patchItem(s: Sequence, itemId: string, patch: Partial<Item>): Sequence {
  const old = s.items.find((x) => x.id === itemId);
  if (!old) return s;
  assertEditable(s, old.track);
  const c = { ...old, ...patch, id: old.id, assetId: old.assetId };
  assertEditable(s, c.track);
  const a = assetOf(s, c);
  if (!compatible(a, c.track)) throw new Error("Media is incompatible with this track.");
  if (
    ![
      c.start,
      c.frames,
      c.sourceIn,
      c.volume,
      c.opacity,
      c.x,
      c.y,
      c.scale,
      c.fadeIn,
      c.fadeOut,
    ].every(Number.isFinite)
  )
    throw new Error("Enter finite numbers.");
  c.start = Math.max(0, Math.round(c.start));
  c.sourceIn = Math.max(0, c.sourceIn);
  c.frames = Math.max(1, Math.round(c.frames));
  if (c.start + c.frames > MAX_SECONDS * s.fps)
    throw new Error(`Sequence limit: ${MAX_SECONDS} seconds.`);
  if (!still(a) && c.sourceIn + c.frames / s.fps > a.duration + 0.001)
    throw new Error("Trim extends past the source media.");
  if (old.title) {
    const title = readTitle(c.title);
    if (!title) throw new Error("Invalid title.");
    c.title = title;
  } else delete c.title;
  c.volume = Math.min(1, Math.max(0, c.volume));
  c.opacity = Math.min(1, Math.max(0, c.opacity));
  c.scale = Math.min(3, Math.max(0.1, c.scale));
  c.x = Math.min(1, Math.max(0, c.x));
  c.y = Math.min(1, Math.max(0, c.y));
  c.fadeIn = Math.min(c.frames, Math.max(0, Math.round(c.fadeIn)));
  c.fadeOut = Math.min(c.frames - c.fadeIn, Math.max(0, Math.round(c.fadeOut)));
  for (const f of EXTRA_TRANSFORM) {
    const v = c[f];
    if (v === undefined) continue;
    if (!Number.isFinite(v)) throw new Error("Enter finite numbers.");
    c[f] = f === "rotation" ? Math.min(360, Math.max(-360, v)) : Math.min(MAX_CROP, Math.max(0, v));
  }
  // Keep at least 10 % visible per axis: the edge being edited gives way.
  for (const [a, b] of [
    ["cropLeft", "cropRight"],
    ["cropTop", "cropBottom"],
  ] as const) {
    const over = (c[a] ?? 0) + (c[b] ?? 0) - MAX_CROP;
    if (over > 1e-9) {
      const give = a in patch ? a : b;
      c[give] = Math.max(0, (c[give] ?? 0) - over);
    }
  }
  for (const f of EFFECTS) {
    const v = c[f];
    if (v === undefined) continue;
    if (!Number.isFinite(v)) throw new Error("Enter finite numbers.");
    c[f] = Math.min(1, Math.max(0, v));
    if (!c[f]) delete c[f];
  }
  for (const f of EXTRA_TRANSFORM) if (!c[f]) delete c[f];
  const fx = a.hasAudio ? readAudioFx(c.audioFx) : undefined;
  if (fx) c.audioFx = fx;
  else delete c.audioFx;
  c.keys = normalizeKeys(c.keys);
  if (!c.keys) delete c.keys;
  return cleanTransitions({ ...s, items: s.items.map((x) => (x.id === itemId ? c : x)) });
}
export function deleteItem(s: Sequence, itemId: string, ripple = false): Sequence {
  const c = s.items.find((x) => x.id === itemId);
  if (!c) return s;
  assertEditable(s, c.track);
  if (
    ripple &&
    s.items.some(
      (x) => x.id !== c.id && x.track === c.track && x.start < end(c) && end(x) > c.start,
    )
  )
    throw new Error(
      "Ripple delete requires a non-overlapping clip. Use Delete for overlapping clips.",
    );
  return cleanTransitions({
    ...s,
    items: s.items
      .filter((x) => x.id !== itemId)
      .map((x) =>
        ripple && x.track === c.track && x.start >= end(c)
          ? { ...x, start: x.start - c.frames }
          : x,
      ),
  });
}
/**
 * Remove a source from the media bin together with every timeline clip that uses it.
 * Crossfades that pointed at a removed clip are dropped. Refuses when one of those clips sits
 * on a locked track, so locked work is never changed behind the user's back.
 */
export function removeAsset(s: Sequence, assetId: string): Sequence {
  if (!s.assets.some((a) => a.id === assetId)) return s;
  const using = s.items.filter((c) => c.assetId === assetId);
  for (const c of using) assertEditable(s, c.track);
  return cleanTransitions({
    ...s,
    assets: s.assets.filter((a) => a.id !== assetId),
    items: s.items.filter((c) => c.assetId !== assetId),
  });
}
export function splitItem(s: Sequence, itemId: string, frame: number): Sequence {
  if (s.items.length >= 200) throw new Error("Limit: 200 clips per sequence.");
  const c = s.items.find((x) => x.id === itemId);
  if (!c) return s;
  assertEditable(s, c.track);
  const cut = Math.round(frame) - c.start;
  if (cut < 1 || cut >= c.frames) throw new Error("Move the playhead inside the selected clip.");
  const { transition, keys, ...rest } = c;
  // Each half keeps the keys that shape it, so the animation plays exactly as before.
  const [headKeys, tailKeys] = splitKeys(keys, cut, c.frames);
  return cleanTransitions({
    ...s,
    items: s.items.flatMap((x) =>
      x.id !== c.id
        ? [x]
        : [
            {
              ...rest,
              ...(headKeys ? { keys: headKeys } : {}),
              // A cut isn't an exit: the first half of a title keeps only its entrance.
              ...(rest.title ? { title: { ...rest.title, animOut: undefined } } : {}),
              frames: cut,
              fadeOut: 0,
              fadeIn: Math.min(c.fadeIn, cut),
            },
            {
              ...rest,
              ...(tailKeys ? { keys: tailKeys } : {}),
              // …and the second half only its exit.
              ...(rest.title ? { title: { ...rest.title, animIn: undefined } } : {}),
              id: id(),
              start: c.start + cut,
              sourceIn: c.sourceIn + cut / s.fps,
              frames: c.frames - cut,
              fadeIn: 0,
              fadeOut: Math.min(c.fadeOut, c.frames - cut),
            },
          ],
    ),
  });
}
/**
 * Put a transition between the previous clip on this clip's track and this one: the clip
 * moves to overlap the previous one's end by `seconds` (at most each clip's length less a
 * frame). Calling it again on a clip that has one changes its style or length.
 */
export function addTransition(
  s: Sequence,
  itemId: string,
  seconds = 0.5,
  style: { kind?: TransitionKind; edge?: Edge } = {},
): Sequence {
  const c = s.items.find((x) => x.id === itemId);
  if (!c) return s;
  assertEditable(s, c.track);
  const previous = s.items
    .filter((x) => x.track === c.track && x.id !== c.id && x.start < c.start)
    .sort((a, b) => b.start - a.start)[0];
  if (!previous) throw new Error("Place a second clip after another clip on this track first.");
  const frames = Math.min(
    Math.max(1, Math.round(seconds * s.fps)),
    previous.frames - 1,
    c.frames - 1,
  );
  if (frames < 1) throw new Error("Both clips need at least two frames.");
  const start = end(previous) - frames;
  if (start + c.frames > MAX_SECONDS * s.fps)
    throw new Error("Transition exceeds the sequence limit.");
  const transition = { from: previous.id, frames, ...readTransitionStyle(style) };
  const next = {
    ...s,
    items: s.items.map((x) =>
      x.id === c.id
        ? { ...x, start, fadeIn: 0, transition }
        : x.id === previous.id
          ? { ...x, fadeOut: 0 }
          : x,
    ),
  };
  if (
    next.items.some(
      (x) =>
        x.track === c.track &&
        x.id !== c.id &&
        x.id !== previous.id &&
        x.start < end({ ...c, start }) &&
        end(x) > start,
    )
  )
    throw new Error("The transition would overlap a third clip. Move it first.");
  return cleanTransitions(next);
}
/** A cross dissolve from the previous clip (see `addTransition`). */
export const crossfade = (s: Sequence, itemId: string, seconds = 0.5) =>
  addTransition(s, itemId, seconds);
/**
 * Remove the transition into this clip. The clip moves back to start where the previous one
 * ends (a straight cut) when that's free; otherwise it stays, cutting in where it starts.
 */
export function removeTransition(s: Sequence, itemId: string): Sequence {
  const c = s.items.find((x) => x.id === itemId);
  if (!c?.transition) return s;
  assertEditable(s, c.track);
  const previous = transitionFrames(s, c)
    ? s.items.find((x) => x.id === c.transition!.from)
    : undefined;
  const { transition: _t, ...rest } = c;
  let moved: Item = rest;
  if (previous) {
    const start = end(previous);
    const free = !s.items.some(
      (x) =>
        x.track === c.track &&
        x.id !== c.id &&
        x.id !== previous.id &&
        x.start < start + c.frames &&
        end(x) > start,
    );
    if (free && start + c.frames <= MAX_SECONDS * s.fps) moved = { ...rest, start };
  }
  return cleanTransitions({ ...s, items: s.items.map((x) => (x.id === c.id ? moved : x)) });
}
/** Resolve track/transition references once, outside per-sample mixing loops. */
export function levelAt(s: Sequence, c: Item, audio = false) {
  const track = trackOf(s, c.track),
    finish = end(c),
    incoming = transitionFrames(s, c);
  const next = audio
    ? s.items.find((x) => x.transition?.from === c.id && transitionFrames(s, x) > 0)
    : undefined;
  const outgoing = next ? transitionFrames(s, next) : 0;
  const muted = audio ? !trackHeard(s, c.track) : track.hidden;
  return (frame: number) => {
    if (muted || frame < c.start || frame >= finish) return 0;
    const age = frame - c.start,
      remaining = finish - frame;
    let level =
      propAt(c, audio ? "volume" : "opacity", frame) *
      Math.min(1, c.fadeIn ? age / c.fadeIn : 1, c.fadeOut ? remaining / c.fadeOut : 1);
    // A cross dissolve fades the incoming picture in; other transitions are drawn by the
    // compositor (see transitionLook). Sound always crossfades.
    if (incoming && (audio || !c.transition?.kind)) level *= Math.min(1, age / incoming);
    if (next && frame >= next.start) level *= Math.max(0, remaining / outgoing);
    return level;
  };
}
export function clipLevel(s: Sequence, c: Item, frame: number, audio = false) {
  return levelAt(s, c, audio)(frame);
}
/**
 * Where a visual clip sits on a `width`×`height` canvas at `frame` (animated position and
 * scale included). The compositor draws with this and the monitor overlay edits with it.
 */
export function clipRect(s: Sequence, c: Item, frame: number, width: number, height: number) {
  if (c.title) {
    // A title's picture is its laid-out text, sized relative to the frame height.
    const L = titleLayout(c.title, height);
    const k = propAt(c, "scale", frame);
    const w = L.w * k,
      h = L.h * k;
    return {
      x: width * propAt(c, "x", frame) - w / 2,
      y: height * propAt(c, "y", frame) - h / 2,
      w,
      h,
    };
  }
  const a = assetOf(s, c);
  const ratio =
    (c.fit === "cover" ? Math.max : Math.min)(width / a.width, height / a.height) *
    propAt(c, "scale", frame);
  const w = a.width * ratio,
    h = a.height * ratio;
  return {
    x: width * propAt(c, "x", frame) - w / 2,
    y: height * propAt(c, "y", frame) - h / 2,
    w,
    h,
  };
}
/** Crop at `frame`, animated, with each axis limited so at least 10 % stays visible. */
export function cropAt(c: Item, frame: number) {
  const axis = (a: number, b: number) => {
    const sum = a + b;
    return sum > MAX_CROP ? [(a * MAX_CROP) / sum, (b * MAX_CROP) / sum] : [a, b];
  };
  const [l, r] = axis(propAt(c, "cropLeft", frame), propAt(c, "cropRight", frame));
  const [t, b] = axis(propAt(c, "cropTop", frame), propAt(c, "cropBottom", frame));
  return { l: l!, r: r!, t: t!, b: b! };
}
/**
 * Full placement of a visual clip at `frame` on a `width`×`height` canvas: the anchor (its
 * position), the uncropped picture size, rotation, crop, and the visible (cropped) rectangle
 * relative to the anchor before rotation. Compositor, hit-testing and the monitor overlay all
 * use this, so what you drag is what is drawn and exported.
 */
export function placement(s: Sequence, c: Item, frame: number, width: number, height: number) {
  const full = clipRect(s, c, frame, width, height);
  const crop = cropAt(c, frame);
  const cx = full.x + full.w / 2,
    cy = full.y + full.h / 2;
  const visible = {
    x: -full.w / 2 + crop.l * full.w,
    y: -full.h / 2 + crop.t * full.h,
    w: full.w * (1 - crop.l - crop.r),
    h: full.h * (1 - crop.t - crop.b),
  };
  const rotation = propAt(c, "rotation", frame);
  const rad = (rotation * Math.PI) / 180;
  return { cx, cy, w: full.w, h: full.h, rotation, rad, crop, visible };
}
export type Placement = ReturnType<typeof placement>;
/** Canvas-space corners of the visible picture (rotated), clockwise from top-left. */
export function corners(p: Placement) {
  const cos = Math.cos(p.rad),
    sin = Math.sin(p.rad);
  const v = p.visible;
  return [
    [v.x, v.y],
    [v.x + v.w, v.y],
    [v.x + v.w, v.y + v.h],
    [v.x, v.y + v.h],
  ].map(([x, y]) => ({ x: p.cx + x! * cos - y! * sin, y: p.cy + x! * sin + y! * cos }));
}
/** Axis-aligned bounds of the visible picture on the canvas. */
export function bounds(p: Placement) {
  const pts = corners(p);
  const xs = pts.map((q) => q.x),
    ys = pts.map((q) => q.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
/** Point (canvas space) → clip-local coordinates relative to the anchor, before rotation. */
export function toLocal(p: Placement, px: number, py: number) {
  const dx = px - p.cx,
    dy = py - p.cy,
    cos = Math.cos(p.rad),
    sin = Math.sin(p.rad);
  return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
}
export function visualItems(s: Sequence, frame: number) {
  return s.items
    .filter(
      (c) =>
        videoTrack(c.track) && frame >= c.start && frame < end(c) && !trackOf(s, c.track).hidden,
    )
    .sort(
      (a, b) => a.track.localeCompare(b.track) || a.start - b.start || a.id.localeCompare(b.id),
    );
}
export function snapFrame(s: Sequence, frame: number, exclude?: string, tolerance = 3) {
  let best = Math.max(0, Math.round(frame)),
    dist = tolerance + 1;
  for (const point of [
    0,
    ...s.items.filter((c) => c.id !== exclude).flatMap((c) => [c.start, end(c)]),
    ...(s.markers ?? []).flatMap((m) => (m.duration ? [m.frame, markerEnd(m)] : [m.frame])),
  ])
    if (Math.abs(point - frame) <= tolerance && Math.abs(point - frame) < dist) {
      best = point;
      dist = Math.abs(point - frame);
    }
  return best;
}
export function changeFps(s: Sequence, fps: 24 | 30): Sequence {
  if (s.tracks.some((t) => t.locked) && s.items.length)
    throw new Error("Unlock tracks before changing frame rate.");
  const ratio = fps / s.fps;
  return cleanTransitions({
    ...s,
    fps,
    notes: mapNotes(s.notes, (f) => f * ratio),
    markers: mapMarkers(s.markers, (f) => f * ratio),
    ...(s.markIn !== undefined ? { markIn: Math.round(s.markIn * ratio) } : {}),
    ...(s.markOut !== undefined ? { markOut: Math.round(s.markOut * ratio) } : {}),
    items: s.items.map((c) => ({
      ...c,
      start: Math.round(c.start * ratio),
      frames: Math.max(1, Math.floor(c.frames * ratio)),
      fadeIn: Math.floor(c.fadeIn * ratio),
      fadeOut: Math.floor(c.fadeOut * ratio),
      ...(c.keys ? { keys: scaleKeys(c.keys, ratio) } : {}),
      ...(c.transition
        ? { transition: { ...c.transition, frames: Math.round(c.transition.frames * ratio) } }
        : {}),
    })),
  });
}
export function parseSequence(value: unknown): Sequence {
  if (!value || typeof value !== "object") throw new Error("Invalid sequence file.");
  const s = value as Sequence;
  if (
    s.format !== "reelcraft-sequence" ||
    s.version !== 1 ||
    typeof s.name !== "string" ||
    ![24, 30].includes(s.fps) ||
    !["16:9", "9:16", "1:1"].includes(s.aspect) ||
    !Array.isArray(s.assets) ||
    !Array.isArray(s.items) ||
    !Array.isArray(s.tracks) ||
    s.assets.length > 50 ||
    s.items.length > 200 ||
    s.tracks.length !== 6
  )
    throw new Error("Unsupported sequence file.");
  if (s.enhancement !== undefined && !validEnhancement(s.enhancement))
    throw new Error("Invalid video enhancement settings.");
  const ids = new Set<string>();
  for (const a of s.assets) {
    if (
      !a ||
      typeof a.id !== "string" ||
      ids.has(a.id) ||
      typeof a.name !== "string" ||
      !["video", "audio", "image"].includes(a.kind) ||
      ![a.size, a.duration, a.width, a.height, a.origin, a.lastModified].every(Number.isFinite) ||
      a.duration <= 0 ||
      a.size < 0 ||
      a.width < 0 ||
      a.height < 0 ||
      (a.kind !== "audio" && (a.width === 0 || a.height === 0)) ||
      typeof a.hasAudio !== "boolean" ||
      !Array.isArray(a.peaks) ||
      a.peaks.length > 256 ||
      !a.peaks.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
    )
      throw new Error("Invalid media metadata.");
    ids.add(a.id);
  }
  if (
    TRACK_IDS.some((t) => s.tracks.filter((x) => x?.id === t).length !== 1) ||
    s.tracks.some((t) => [t.locked, t.muted, t.hidden].some((v) => typeof v !== "boolean"))
  )
    throw new Error("Invalid tracks.");
  const itemIds = new Set<string>();
  for (const c of s.items) {
    const title = c && "title" in c ? readTitle(c.title) : undefined;
    if (title === null || (title && c.assetId !== "")) throw new Error("Invalid title.");
    const a = title ? assetOf(s, { ...c, title }) : s.assets.find((a) => a.id === c?.assetId);
    if (
      !c ||
      typeof c.id !== "string" ||
      itemIds.has(c.id) ||
      !a ||
      !TRACK_IDS.includes(c.track) ||
      !compatible(a, c.track) ||
      ![c.start, c.frames, c.fadeIn, c.fadeOut].every(Number.isInteger) ||
      c.start < 0 ||
      c.frames < 1 ||
      end(c) > MAX_SECONDS * s.fps ||
      ![c.sourceIn, c.volume, c.opacity, c.x, c.y, c.scale].every(Number.isFinite) ||
      c.sourceIn < 0 ||
      c.volume < 0 ||
      c.volume > 1 ||
      c.opacity < 0 ||
      c.opacity > 1 ||
      c.x < 0 ||
      c.x > 1 ||
      c.y < 0 ||
      c.y > 1 ||
      c.scale < 0.1 ||
      c.scale > 3 ||
      !["contain", "cover"].includes(c.fit) ||
      c.fadeIn < 0 ||
      c.fadeOut < 0 ||
      c.fadeIn + c.fadeOut > c.frames ||
      EXTRA_TRANSFORM.some((f) => {
        const v = c[f];
        if (v === undefined) return false;
        return (
          !Number.isFinite(v) || (f === "rotation" ? Math.abs(v) > 360 : v < 0 || v > MAX_CROP)
        );
      }) ||
      EFFECTS.some(
        (f) => c[f] !== undefined && !(Number.isFinite(c[f]) && c[f]! >= 0 && c[f]! <= 1),
      ) ||
      (c.cropLeft ?? 0) + (c.cropRight ?? 0) > MAX_CROP + 1e-9 ||
      (c.cropTop ?? 0) + (c.cropBottom ?? 0) > MAX_CROP + 1e-9 ||
      (!still(a) && c.sourceIn + c.frames / s.fps > a.duration + 0.001)
    )
      throw new Error("Invalid clip range or settings.");
    if (
      c.transition &&
      (!Number.isInteger(c.transition.frames) ||
        c.transition.frames < 1 ||
        typeof c.transition.from !== "string")
    )
      throw new Error("Invalid transition.");
    itemIds.add(c.id);
  }
  const clean = structuredClone(s);
  // Grading fields are validated like the Shorts editor's; anything malformed is dropped.
  // Keyframes likewise: malformed keys are dropped and values clamped to each property's range.
  clean.items = clean.items.map((c) => {
    const {
      colorGrade: _cg,
      grade: _g,
      keys: _k,
      title: _t,
      transition: tr,
      blend: _b,
      key: _key,
      audioFx: _fx,
      ...rest
    } = c;
    const keys = readKeyframes(c.keys);
    const title = c.title ? readTitle(c.title) : null;
    // Transition styles are validated; an unknown one becomes a cross dissolve.
    const transition = tr && { from: tr.from, frames: tr.frames, ...readTransitionStyle(tr) };
    return {
      ...rest,
      ...readGradable(c),
      ...(keys ? { keys } : {}),
      ...(title ? { title } : {}),
      ...(transition ? { transition } : {}),
      // Blend modes and keys are validated; unknown or malformed ones are dropped.
      ...(readBlend(c.blend) ? { blend: readBlend(c.blend) } : {}),
      ...(readKey(c.key) && !c.title ? { key: readKey(c.key) } : {}),
      // Audio effects are validated (ranges clamped); only clips with sound keep them.
      ...(!c.title && assetOf(s, c)?.hasAudio && readAudioFx(c.audioFx)
        ? { audioFx: readAudioFx(c.audioFx) }
        : {}),
    };
  });
  // Mixer settings are clamped; anything malformed is dropped.
  clean.tracks = clean.tracks.map(cleanTrack);
  const notes = readNotes(s.notes);
  if (notes) clean.notes = notes;
  else delete clean.notes;
  const markers = readMarkers(s.markers, MAX_SECONDS * clean.fps);
  if (markers) clean.markers = markers;
  else delete clean.markers;
  if (typeof s.brandKitId !== "string" || !/^[A-Za-z0-9-]{1,40}$/.test(s.brandKitId))
    delete clean.brandKitId;
  // Output gain is clamped to its range; anything else (or 0) is dropped.
  if (typeof s.outputGain === "number" && Number.isFinite(s.outputGain) && s.outputGain !== 0)
    clean.outputGain = Math.max(-MAX_OUTPUT_GAIN, Math.min(MAX_OUTPUT_GAIN, s.outputGain));
  else delete clean.outputGain;
  // Three-point edit marks: kept when they're in range, dropped otherwise.
  clean.assets = clean.assets.map((a) => cleanSourceMarks(a));
  const marks = cleanSequenceMarks(s, s);
  delete clean.markIn;
  delete clean.markOut;
  if (marks.markIn !== undefined) clean.markIn = marks.markIn;
  if (marks.markOut !== undefined) clean.markOut = marks.markOut;
  const video = s.targets?.video,
    audio = s.targets?.audio;
  delete clean.targets;
  const targets = {
    ...(typeof video === "string" && TRACK_IDS.includes(video) && videoTrack(video)
      ? { video }
      : {}),
    ...(typeof audio === "string" && TRACK_IDS.includes(audio) && !videoTrack(audio)
      ? { audio }
      : {}),
  };
  if (Object.keys(targets).length) clean.targets = targets;
  return cleanTransitions(clean);
}
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** Source marks inside the media (In before Out); stills have none. */
export function cleanSourceMarks(a: Asset): Asset {
  const { markIn, markOut, ...rest } = a;
  if (a.kind !== "video" && a.kind !== "audio") return rest;
  const out: Asset = rest;
  const i = finite(markIn) && markIn > 0 && markIn < a.duration ? markIn : undefined;
  const o = finite(markOut) && markOut > (i ?? 0) && markOut < a.duration ? markOut : undefined;
  if (i !== undefined) out.markIn = i;
  if (o !== undefined) out.markOut = o;
  return out;
}
/** Timeline marks as whole frames within the sequence limit, In not after Out. */
export function cleanSequenceMarks(
  s: Pick<Sequence, "fps">,
  marks: { markIn?: unknown; markOut?: unknown },
): { markIn?: number; markOut?: number } {
  const limit = MAX_SECONDS * s.fps;
  const ok = (v: unknown): v is number =>
    Number.isInteger(v) && (v as number) >= 0 && (v as number) < limit;
  const i = ok(marks.markIn) ? marks.markIn : undefined;
  const o =
    ok(marks.markOut) && (i === undefined || marks.markOut >= i) ? marks.markOut : undefined;
  return { ...(i !== undefined ? { markIn: i } : {}), ...(o !== undefined ? { markOut: o } : {}) };
}
