// Export a Sequence Studio timeline as OpenTimelineIO (.otio), the open interchange format from
// the Academy Software Foundation. DaVinci Resolve imports it directly, and the OTIO tools and
// plugins carry it into Avid, Premiere Pro, Hiero/Nuke Studio, RV and many pipelines.
//
// The file is OTIO's own JSON. It uses the schema versions of OTIO 0.14 (Clip.1 with a single
// media_reference), which every newer release upgrades on reading, so older readers such as the
// ones built into editors open it too.
//
// What carries over: clips with their source ranges and file names on their tracks (each video
// track's sound on its own audio track, as editors expect), gaps, crossfades as dissolves,
// hidden and unheard tracks as disabled, and markers with their colours. Titles and notes become
// markers too. Anything OTIO has no field for is listed for the person to redo.
import { sortMarkers, type MarkerColor } from "./markers";
import {
  type Asset,
  type Item,
  type Sequence,
  type TrackId,
  assetOf,
  end,
  trackHeard,
} from "./model";
import { lanes, notCarried } from "./fcpxml";
import type { TransitionKind } from "./transitions";

/** What the export carried and what it couldn't, for the person to redo in their editor. */
export interface OtioExport {
  json: string;
  clips: number;
  tracks: number;
  notes: string[];
}

type Json = { [k: string]: unknown };

/** OTIO's marker colours for ours; titles and notes use colours our markers never do. */
const COLORS: Record<MarkerColor, string> = {
  green: "GREEN",
  red: "RED",
  purple: "PURPLE",
  orange: "ORANGE",
  yellow: "YELLOW",
  white: "WHITE",
  blue: "BLUE",
  cyan: "CYAN",
};
export const TITLE_COLOR = "MAGENTA";
export const NOTE_COLOR = "PINK";

/** Build the .otio JSON for the sequence. */
export function sequenceToOtio(s: Sequence): OtioExport {
  const fps = s.fps;
  const time = (value: number): Json => ({ OTIO_SCHEMA: "RationalTime.1", rate: fps, value });
  const range = (start: number, duration: number): Json => ({
    OTIO_SCHEMA: "TimeRange.1",
    start_time: time(start),
    duration: time(duration),
  });
  const item = (schema: string, name: string, extra: Json): Json => ({
    OTIO_SCHEMA: schema,
    metadata: {},
    name,
    effects: [],
    markers: [],
    enabled: true,
    ...extra,
  });
  const marker = (
    name: string,
    start: number,
    duration: number,
    color: string,
    comment: string,
    kind: string,
  ): Json => ({
    OTIO_SCHEMA: "Marker.2",
    metadata: { reelcraft: { kind } },
    name,
    marked_range: range(start, duration),
    color,
    comment,
  });

  // Every clip of one file shares its description; the path is just the file name, because the
  // browser never sees folders: relink in your editor.
  const reference = (a: Asset, used: number): Json => ({
    OTIO_SCHEMA: "ExternalReference.1",
    metadata: {
      reelcraft: {
        kind: a.kind,
        ...(a.kind !== "audio" ? { width: a.width, height: a.height } : {}),
        has_audio: a.hasAudio,
      },
    },
    name: a.name,
    target_url: a.name,
    // Stills have no length of their own.
    available_range:
      a.kind === "image" ? null : range(0, Math.max(Math.ceil(a.duration * fps), used)),
  });

  const transition = (frames: number, kind: TransitionKind | undefined): Json => ({
    OTIO_SCHEMA: "Transition.1",
    metadata: kind && kind !== "crossfade" ? { reelcraft: { kind } } : {},
    name: kind && kind !== "crossfade" ? kind : "Cross dissolve",
    transition_type: "SMPTE_Dissolve",
    // The dissolve starts where the incoming clip starts (as in Sequence Studio): the cut is
    // there, and the outgoing clip plays on into its handle for the length of the dissolve.
    in_offset: time(0),
    out_offset: time(frames),
  });

  /** One OTIO track: the lane's clips in order, with gaps between and dissolves at crossfades. */
  const track = (
    lane: ReturnType<typeof lanes>[number],
    name: string,
    kind: "Video" | "Audio",
    t: TrackId,
    enabled: boolean,
  ): Json => {
    const children: Json[] = [];
    let at = 0;
    lane.forEach(({ item: c, fadeFromPrev, fadeToNext }, i) => {
      const a = assetOf(s, c);
      // A clip that crossfades into the next one is cut where the next one starts.
      const stop = fadeToNext ? lane[i + 1]!.item.start : end(c);
      if (fadeFromPrev) children.push(transition(fadeFromPrev, c.transition?.kind));
      else if (c.start > at)
        children.push(item("Gap.1", "", { source_range: range(0, c.start - at) }));
      const inF = a.kind === "image" ? 0 : Math.round(c.sourceIn * fps);
      children.push(
        item("Clip.1", a.name, {
          metadata: { reelcraft: clipMeta(c, kind) },
          source_range: range(inF, stop - c.start),
          media_reference: reference(a, inF + c.frames),
        }),
      );
      at = stop;
    });
    return item("Track.1", name, {
      metadata: { reelcraft: { track: t, locked: s.tracks.find((x) => x.id === t)!.locked } },
      enabled,
      source_range: null,
      kind,
      children,
    });
  };

  const tracks: Json[] = [];
  const named = (t: TrackId, suffix: string, n: number) =>
    `${t}${suffix}${n > 0 ? ` (${n + 1})` : ""}`;
  // Stack order runs bottom to top: V1, V2, V3, then the sound.
  for (const t of ["V1", "V2", "V3"] as const)
    lanes(s, t, (c) => !c.title).forEach((lane, n) =>
      tracks.push(
        track(lane, named(t, "", n), "Video", t, !s.tracks.find((x) => x.id === t)!.hidden),
      ),
    );
  // Each video track's sound gets an audio track of its own, then A1–A3.
  for (const t of ["V1", "V2", "V3", "A1", "A2", "A3"] as const)
    lanes(s, t, (c) => !c.title && assetOf(s, c).hasAudio).forEach((lane, n) =>
      tracks.push(
        track(lane, named(t, t.startsWith("V") ? " sound" : "", n), "Audio", t, trackHeard(s, t)),
      ),
    );

  // Timeline markers (with their colours), titles and notes, all on the timeline itself.
  const markers: Json[] = [];
  for (const m of sortMarkers(s.markers ?? []))
    markers.push(
      marker(
        m.name || "Marker",
        m.frame,
        m.duration ?? 0,
        COLORS[m.color],
        m.comment ?? "",
        "marker",
      ),
    );
  for (const c of [...s.items].filter((c) => c.title).sort((a, b) => a.start - b.start)) {
    const text = c.title!.text;
    const first =
      text
        .split("\n")
        .find((l) => l.trim())
        ?.trim() ?? "Title";
    markers.push(
      marker(
        first.slice(0, 80),
        c.start,
        c.frames,
        TITLE_COLOR,
        `Title (${c.track}): ${text.replace(/\r?\n/g, " / ")}`,
        "title",
      ),
    );
  }
  for (const n of [...(s.notes ?? [])].sort((a, b) => a.frame - b.frame)) {
    const first =
      n.text
        .split("\n")
        .find((l) => l.trim())
        ?.trim() ?? "Note";
    markers.push(
      marker(
        `${n.done ? "✓ " : ""}${first}`.slice(0, 80),
        n.frame,
        0,
        NOTE_COLOR,
        `Note: ${n.text.replace(/\r?\n/g, " / ")}`,
        "note",
      ),
    );
  }

  const timeline = {
    OTIO_SCHEMA: "Timeline.1",
    metadata: {
      reelcraft: { fps, aspect: s.aspect, output_gain_db: s.outputGain ?? 0 },
    },
    name: s.name || "Sequence",
    global_start_time: time(0),
    tracks: item("Stack.1", "tracks", { source_range: null, markers, children: tracks }),
  };

  const notes = notCarried(s, { levels: false, dips: false });
  if ((s.notes ?? []).length || s.items.some((c) => c.title))
    notes.push(
      `Titles are ${TITLE_COLOR.toLowerCase()} markers and notes are ${NOTE_COLOR.toLowerCase()} markers, so they stand apart from your own`,
    );
  return {
    json: JSON.stringify(timeline, null, 4) + "\n",
    clips: s.items.filter((c) => !c.title).length,
    tracks: tracks.length,
    notes,
  };
}

/** The clip's own settings, kept under "reelcraft" for tools that read them (editors ignore them). */
function clipMeta(c: Item, kind: "Video" | "Audio") {
  return {
    track: c.track,
    ...(kind === "Video" ? { opacity: c.opacity } : { volume: c.volume }),
    ...(c.fadeIn ? { fade_in_frames: c.fadeIn } : {}),
    ...(c.fadeOut ? { fade_out_frames: c.fadeOut } : {}),
  };
}
