// CMX 3600 edit decision lists for Sequence Studio. An EDL describes one track of cuts and
// dissolves by source and record timecode, so each track becomes its own .edl. Adobe Premiere
// Pro, DaVinci Resolve, Avid Media Composer and OpenTimelineIO read them; they relink the media
// from the clip names (or, with file-name reels, from reel names).
import { type MarkerColor, sortMarkers } from "./markers";
import {
  type Item,
  type Sequence,
  type TrackId,
  TRACK_IDS,
  assetOf,
  end,
  trackHeard,
  transitionFrames,
  videoTrack,
} from "./model";

export type ReelMode = "ax" | "file";
export interface EdlOptions {
  tracks: TrackId[];
  /** Video tracks: list each clip's own sound with its picture (AA/V). */
  sound: boolean;
  /** Record timecode of the sequence's first frame: 1 hour (the broadcast convention) or zero. */
  startHour: 0 | 1;
  /** "ax": every reel is AX and the clip name identifies the media; "file": 8-character reels. */
  reels: ReelMode;
  /** Timeline markers as Avid-style locators (`* LOC:`). */
  markers: boolean;
}
export const DEFAULT_EDL: Omit<EdlOptions, "tracks"> = {
  sound: true,
  startHour: 1,
  reels: "ax",
  markers: true,
};

export interface EdlFile {
  track: TrackId;
  name: string;
  text: string;
  events: number;
}
export interface EdlExport {
  files: EdlFile[];
  /** What EDLs can't carry, for the person to redo in their editor. */
  notes: string[];
}

/** Non-drop-frame timecode HH:MM:SS:FF (Sequence Studio runs at 24 or 30 fps, never 29.97). */
export function timecode(frame: number, fps: number) {
  const f = Math.max(0, Math.round(frame));
  const p = (n: number) => String(n).padStart(2, "0");
  const secs = Math.floor(f / fps);
  return `${p(Math.floor(secs / 3600))}:${p(Math.floor(secs / 60) % 60)}:${p(secs % 60)}:${p(f % fps)}`;
}

/** Media-carrying clips on a track that an EDL can describe (titles are graphics, not media). */
export const edlClips = (s: Sequence, track: TrackId) =>
  s.items.filter((c) => c.track === track && !c.title && c.frames > 0);

/** Tracks with something to list. */
export const edlTracks = (s: Sequence) => TRACK_IDS.filter((t) => edlClips(s, t).length > 0);

export interface Segment {
  item: Item;
  /** Timeline frames [from, to). */
  from: number;
  to: number;
}

/**
 * The track as a single layer: where clips overlap, the one drawn on top (the later start; on
 * a tie, as the preview orders them) is the one listed, and an earlier clip resumes after a
 * shorter one ends. A crossfade's incoming clip takes over at its start.
 */
export function flattenTrack(s: Sequence, track: TrackId): Segment[] {
  const clips = edlClips(s, track);
  const cuts = [...new Set(clips.flatMap((c) => [c.start, end(c)]))].sort((a, b) => a - b);
  const out: Segment[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i]!,
      to = cuts[i + 1]!;
    const top = clips
      .filter((c) => c.start <= from && end(c) >= to)
      .sort((a, b) => b.start - a.start || b.id.localeCompare(a.id))[0];
    if (!top) continue;
    const last = out.at(-1);
    if (last && last.item.id === top.id && last.to === from) last.to = to;
    else out.push({ item: top, from, to });
  }
  return out;
}

const RESERVED = new Set(["AX", "BL", "BLACK"]);
/** A reel name for each source: AX, or up to 8 characters from its file name, unique. */
export function reelNames(s: Sequence, mode: ReelMode): Map<string, string> {
  const names = new Map<string, string>();
  if (mode === "ax") {
    for (const a of s.assets) names.set(a.id, "AX");
    return names;
  }
  const used = new Set<string>();
  for (const a of s.assets) {
    const base =
      a.name
        .replace(/\.[^.]*$/, "")
        .toUpperCase()
        .replace(/[^A-Z0-9_]/g, "")
        .slice(0, 8) || "REEL";
    let reel = base;
    for (let n = 1; used.has(reel) || RESERVED.has(reel); n++)
      reel = base.slice(0, 8 - String(n).length) + n;
    used.add(reel);
    names.set(a.id, reel);
  }
  return names;
}

const LOC_COLOR: Record<MarkerColor, string> = {
  green: "GREEN",
  red: "RED",
  purple: "MAGENTA",
  orange: "YELLOW",
  yellow: "YELLOW",
  white: "WHITE",
  blue: "BLUE",
  cyan: "CYAN",
};

/** One line of text, without control characters (EDLs are line-based). */
const line = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The EDL for one track. */
export function trackToEdl(
  s: Sequence,
  track: TrackId,
  opts: Omit<EdlOptions, "tracks">,
  reels = reelNames(s, opts.reels),
): EdlFile {
  const fps = s.fps;
  const offset = opts.startHour * 3600 * fps;
  const tc = (frame: number) => timecode(frame, fps);
  const rec = (frame: number) => tc(offset + frame);
  const video = videoTrack(track);
  const heard = trackHeard(s, track);
  const channel = (c: Item) =>
    !video ? "AA" : opts.sound && heard && assetOf(s, c).hasAudio ? "AA/V" : "V";
  /** Source frame shown at timeline frame `f` (stills count from zero). */
  const src = (c: Item, f: number) =>
    (assetOf(s, c).kind === "image" ? 0 : Math.round(c.sourceIn * fps)) + (f - c.start);
  const row = (
    n: number,
    reel: string,
    ch: string,
    how: string,
    a: number,
    b: number,
    from: number,
    to: number,
  ) =>
    `${String(n).padStart(3, "0")}  ${reel.padEnd(8)} ${ch.padEnd(6)}${how} ${tc(a)} ${tc(b)} ${rec(from)} ${rec(to)}`;

  const segments = flattenTrack(s, track);
  if (segments.length > 999)
    throw new Error(`${track} has ${segments.length} edits; an EDL holds at most 999.`);
  const markers = opts.markers ? sortMarkers(s.markers ?? []) : [];
  // Each locator follows the event it falls in (or the last one before it).
  const owner = (frame: number) => {
    let k = 0;
    segments.forEach((g, i) => {
      if (g.from <= frame) k = i;
    });
    return k;
  };
  const lines = [
    `TITLE: ${line(`${s.name || "Sequence"} ${track}`).slice(0, 70)}`,
    "FCM: NON-DROP FRAME",
    "",
  ];
  segments.forEach((g, i) => {
    const c = g.item,
      a = assetOf(s, c),
      n = i + 1;
    const prev = segments[i - 1];
    const fade =
      prev && prev.to === g.from && g.from === c.start && c.transition?.from === prev.item.id
        ? Math.min(999, transitionFrames(s, c), g.to - g.from)
        : 0;
    if (fade > 0) {
      const p = prev!.item,
        at = src(p, g.from);
      lines.push(
        row(n, reels.get(p.assetId) ?? "AX", channel(p), "C       ", at, at, g.from, g.from),
      );
      lines.push(
        row(
          n,
          reels.get(c.assetId) ?? "AX",
          channel(c),
          `D    ${String(fade).padStart(3, "0")}`,
          src(c, g.from),
          src(c, g.to),
          g.from,
          g.to,
        ),
      );
      lines.push(`* FROM CLIP NAME: ${line(assetOf(s, p).name)}`);
      lines.push(`* TO CLIP NAME: ${line(a.name)}`);
    } else {
      lines.push(
        row(
          n,
          reels.get(c.assetId) ?? "AX",
          channel(c),
          "C       ",
          src(c, g.from),
          src(c, g.to),
          g.from,
          g.to,
        ),
      );
      lines.push(`* FROM CLIP NAME: ${line(a.name)}`);
    }
    lines.push(`* SOURCE FILE: ${line(a.name)}`);
    for (const m of markers)
      if (owner(m.frame) === i)
        lines.push(
          `* LOC: ${rec(m.frame)} ${LOC_COLOR[m.color].padEnd(7)} ${line(m.name) || "Marker"}`,
        );
    lines.push("");
  });
  const base = (s.name || "Sequence").replace(/[^a-z0-9_-]/gi, "_");
  return {
    track,
    name: `${base}-${track}.edl`,
    text: lines.join("\r\n"),
    events: segments.length,
  };
}

/** EDLs for the chosen tracks, and what they couldn't carry. */
export function sequenceToEdl(s: Sequence, opts: EdlOptions): EdlExport {
  const tracks = opts.tracks.filter((t) => edlClips(s, t).length > 0);
  if (!tracks.length) throw new Error("Choose a track with clips on it.");
  const reels = reelNames(s, opts.reels);
  const files = tracks.map((t) => trackToEdl(s, t, opts, reels));

  const clips = s.items.filter((c) => !c.title && tracks.includes(c.track));
  const count = (test: (c: Item) => unknown) => clips.filter(test).length;
  const n = (k: number, what: string) => (k ? `${k} clip${k === 1 ? "" : "s"} with ${what}` : "");
  const covered = tracks.reduce((sum, t) => {
    const shown = new Set(flattenTrack(s, t).map((g) => g.item.id));
    return sum + edlClips(s, t).filter((c) => !shown.has(c.id)).length;
  }, 0);
  // Overlaps other than crossfades: only the clip on top is listed there.
  const overlapping = tracks.some((t) =>
    edlClips(s, t).some((c, _, all) =>
      all.some(
        (d) =>
          d !== c &&
          d.start >= c.start &&
          d.start < end(c) &&
          !(d.transition?.from === c.id && transitionFrames(s, d) && end(c) <= end(d)),
      ),
    ),
  );
  // No EDL can hold titles, wherever they are.
  const titles = s.items.filter((c) => c.title).length;
  const styled = count((c) => {
    const k = transitionFrames(s, c) ? (c.transition?.kind ?? "crossfade") : undefined;
    return k && k !== "crossfade";
  });
  const notes = [
    n(
      count(
        (c) =>
          c.x !== 0.5 ||
          c.y !== 0.5 ||
          c.scale !== 1 ||
          c.rotation ||
          c.cropLeft ||
          c.cropRight ||
          c.cropTop ||
          c.cropBottom,
      ),
      "position, scale, rotation or crop changes",
    ),
    n(
      count((c) => c.opacity !== 1 || c.blend || c.key),
      "opacity, blend modes or screen keys",
    ),
    n(
      count((c) => c.colorGrade || c.grade || c.blur || c.sharpen || c.vignette),
      "grades, looks or effects",
    ),
    n(
      count((c) => c.fadeIn || c.fadeOut),
      "fades in/out",
    ),
    n(
      count((c) => c.volume !== 1 || c.audioFx),
      "volume changes or audio effects",
    ),
    n(
      count((c) => c.keys && Object.keys(c.keys).length),
      "keyframes",
    ),
    styled
      ? `${styled} wipe, push, slide, iris, zoom or dip transition${styled === 1 ? "" : "s"} listed as dissolves`
      : "",
    covered
      ? `${covered} clip${covered === 1 ? "" : "s"} hidden under another clip on the same track — left out`
      : overlapping
        ? "Overlapping clips on one track — the one on top is listed where they overlap"
        : "",
    titles
      ? `${titles} title${titles === 1 ? "" : "s"} — EDLs list media only (download them as subtitles, or use Export XML)`
      : "",
    s.tracks.some((t) => tracks.includes(t.id) && (t.gain || t.pan)) || s.outputGain
      ? "Track mixer and output gain settings"
      : "",
  ].filter(Boolean);
  return { files, notes };
}
