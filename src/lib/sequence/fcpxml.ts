// Export a Sequence Studio timeline as Final Cut Pro 7 XML ("xmeml"), the interchange format
// that Adobe Premiere Pro (File › Import) and DaVinci Resolve (File › Import › Timeline) both
// read. It carries the edit: clips with their source in/out points on their tracks, each video
// clip's sound, crossfades as dissolves, volume, opacity, mutes and locks; titles become
// markers. Transitions follow Apple's documented pattern (a centred transitionitem, with the
// neighbouring clipitems' end/start set to -1).
import { markerEnd, sortMarkers } from "./markers";
import {
  type Asset,
  type Item,
  type Sequence,
  type TrackId,
  assetOf,
  dimensions,
  end,
  transitionFrames,
  trackHeard,
} from "./model";
import type { TransitionKind } from "./transitions";
import { propAt } from "./keyframes";

const esc = (v: string | number) =>
  String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const tag = (name: string, body: string | number) => `<${name}>${esc(body)}</${name}>`;

/** What the export carried and what it couldn't, for the person to redo in their editor. */
export interface XmlExport {
  xml: string;
  clips: number;
  notes: string[];
}

interface Placed {
  item: Item;
  /** Crossfade from the previous clip in this lane (frames), or 0. */
  fadeFromPrev: number;
  /** A crossfade into the next clip in this lane follows. */
  fadeToNext: boolean;
}

/**
 * Split a track's clips into lanes with no overlaps (FCP tracks can't overlap clips), keeping
 * crossfaded pairs together in one lane.
 */
export function lanes(s: Sequence, track: TrackId, media: (c: Item) => boolean): Placed[][] {
  const items = s.items
    .filter((c) => c.track === track && media(c))
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const out: Item[][] = [];
  for (const c of items) {
    const from = transitionFrames(s, c) ? c.transition!.from : undefined;
    let lane = from ? out.find((l) => l.at(-1)?.id === from) : undefined;
    lane ??= out.find((l) => end(l.at(-1)!) <= c.start);
    if (lane) lane.push(c);
    else out.push([c]);
  }
  return out.map((lane) =>
    lane.map((c, i) => {
      const next = lane[i + 1];
      const fade = i > 0 && c.transition?.from === lane[i - 1]!.id ? transitionFrames(s, c) : 0;
      return {
        item: c,
        fadeFromPrev: fade,
        fadeToNext: !!next && next.transition?.from === c.id && transitionFrames(s, next) > 0,
      };
    }),
  );
}

/**
 * What an interchange export can't carry, as lines for the person to redo in their editor.
 * `levels`: clip opacity and volume are exported (at each clip's start); `dips`: dip-to-colour
 * transitions are exported as such (otherwise they count among the restyled transitions).
 */
export function notCarried(s: Sequence, opts: { levels: boolean; dips: boolean }): string[] {
  const notes: string[] = [];
  const counts = {
    motion: 0,
    crop: 0,
    keys: 0,
    levels: 0,
    grade: 0,
    fades: 0,
    titles: 0,
    styled: 0,
    blend: 0,
    effects: 0,
    audioFx: 0,
  };
  for (const c of s.items) {
    if (c.title) {
      counts.titles++;
      continue;
    }
    if (c.x !== 0.5 || c.y !== 0.5 || c.scale !== 1 || c.rotation) counts.motion++;
    if (c.cropLeft || c.cropRight || c.cropTop || c.cropBottom) counts.crop++;
    if (c.keys && Object.keys(c.keys).length) counts.keys++;
    if (c.opacity !== 1 || c.volume !== 1) counts.levels++;
    if (c.colorGrade || c.grade) counts.grade++;
    if (c.fadeIn || c.fadeOut) counts.fades++;
    if (c.blend || c.key) counts.blend++;
    if (c.audioFx) counts.audioFx++;
    if (c.blur || c.sharpen || c.vignette || c.keys?.blur || c.keys?.sharpen || c.keys?.vignette)
      counts.effects++;
    const style = transitionFrames(s, c) ? c.transition?.kind : undefined;
    if (
      style &&
      style !== "crossfade" &&
      !(opts.dips && (style === "dip-black" || style === "dip-white"))
    )
      counts.styled++;
  }
  const n = (k: number, what: string) => (k ? `${k} clip${k === 1 ? "" : "s"} with ${what}` : "");
  for (const line of [
    n(counts.motion, "position, scale or rotation changes — reposition them in your editor"),
    n(counts.crop, "crops — re-crop them"),
    opts.levels ? "" : n(counts.levels, "opacity or volume changes — set the levels there"),
    n(
      counts.keys,
      opts.levels
        ? "keyframes — the value at each clip's start is used"
        : "keyframes — redo them there",
    ),
    n(counts.grade, "colour grades or looks — regrade, or apply the same LUT there"),
    n(counts.fades, "fades in/out — add them as transitions there"),
    n(counts.blend, "blend modes or green/blue screen keys — set them there"),
    n(counts.effects, "blur, sharpen or vignette — add those effects there"),
    n(counts.audioFx, "audio effects (EQ, gate or compressor) — add them there"),
    counts.styled
      ? `${counts.styled} ${opts.dips ? "wipe, push, slide, iris or zoom" : "dip, wipe, push, slide, iris or zoom"} transition${counts.styled === 1 ? "" : "s"} exported as cross dissolves — swap in the matching transition there`
      : "",
    counts.titles
      ? `${counts.titles} title${counts.titles === 1 ? "" : "s"} exported as markers with their text — rebuild them as text layers`
      : "",
  ])
    if (line) notes.push(line);
  const mixed = s.tracks.filter((t) => t.gain || t.pan);
  if (mixed.length)
    notes.push(
      `Track mixer settings (${mixed
        .map(
          (t) =>
            `${t.id} ${t.gain ? `${t.gain > 0 ? "+" : ""}${t.gain.toFixed(1)} dB` : ""}${t.gain && t.pan ? ", " : ""}${t.pan ? `pan ${t.pan < 0 ? "L" : "R"}${Math.round(Math.abs(t.pan) * 100)}` : ""}`,
        )
        .join("; ")}) — set the track levels there`,
    );
  if (s.tracks.some((t) => t.solo))
    notes.push("Soloed tracks: the other tracks' sound is exported disabled");
  if (s.outputGain)
    notes.push(
      `Output gain of ${s.outputGain > 0 ? "+" : ""}${s.outputGain.toFixed(1)} dB — apply it to the mix there`,
    );
  return notes;
}

/** Build the XML for the sequence at `res` (the frame size of the exported sequence). */
export function sequenceToFcpXml(s: Sequence, res: 720 | 1080 | 2160 = 1080): XmlExport {
  const fps = s.fps;
  const rate = `<rate>${tag("timebase", fps)}${tag("ntsc", "FALSE")}</rate>`;
  const { width, height } = dimensions(s, res);
  const total = Math.max(0, ...s.items.map(end));
  const notes: string[] = [];
  // One <file> per source; later references use its id alone.
  const fileIds = new Map<string, string>();
  const written = new Set<string>();
  const fileFor = (a: Asset, frames: number) => {
    let fid = fileIds.get(a.id);
    if (!fid) fileIds.set(a.id, (fid = `file-${fileIds.size + 1}`));
    if (written.has(fid)) return `<file id="${fid}"/>`;
    written.add(fid);
    const duration = a.kind === "image" ? Math.max(frames, total) : Math.ceil(a.duration * fps);
    const video =
      a.kind !== "audio"
        ? `<video><samplecharacteristics>${tag("width", a.width)}${tag("height", a.height)}</samplecharacteristics></video>`
        : "";
    const audio = a.hasAudio
      ? `<audio><samplecharacteristics>${tag("depth", 16)}${tag("samplerate", 48000)}</samplecharacteristics>${tag("channelcount", 2)}</audio>`
      : "";
    return (
      `<file id="${fid}">${tag("name", a.name)}` +
      // The browser never sees folders, so the path is the file name: relink in your editor.
      `${tag("pathurl", `file://localhost/${encodeURIComponent(a.name)}`)}` +
      `${rate}${tag("duration", duration)}<media>${video}${audio}</media></file>`
    );
  };

  let nextId = 1;
  const clipIds = new Map<string, { video?: string; audio?: string }>();
  const links: {
    id: string;
    media: "video" | "audio";
    track: number;
    index: number;
    item: string;
  }[] = [];

  const filter = (
    name: string,
    effectid: string,
    type: "video" | "audio",
    param: string,
    value: number,
    max: number,
  ) =>
    `<filter><effect>${tag("name", name)}${tag("effectid", effectid)}${tag("effectcategory", type === "audio" ? "audiolevels" : "motion")}${tag("effecttype", type === "audio" ? "audiolevels" : "motion")}${tag("mediatype", type)}` +
    `<parameter>${tag("parameterid", param)}${tag("name", name === "Audio Levels" ? "Level" : name)}${tag("valuemin", 0)}${tag("valuemax", max)}${tag("value", +value.toFixed(4))}</parameter></effect></filter>`;

  // Dips go across as FCP 7's Dip to Color Dissolve; wipes, pushes, slides, irises and
  // zooms have no portable equivalent, so they arrive as cross dissolves (and are reported).
  const dip = (color: number) =>
    `<effect>${tag("name", "Dip to Color Dissolve")}${tag("effectid", "Dip to Color Dissolve")}${tag("effectcategory", "Dissolve")}${tag("effecttype", "transition")}${tag("mediatype", "video")}` +
    `<parameter>${tag("parameterid", "color")}${tag("name", "Color")}<value>${tag("alpha", 255)}${tag("red", color)}${tag("green", color)}${tag("blue", color)}</value></parameter></effect>`;
  const transition = (
    start: number,
    stop: number,
    type: "video" | "audio",
    kind: TransitionKind | undefined,
  ) =>
    `<transitionitem>${rate}${tag("start", start)}${tag("end", stop)}${tag("alignment", "center")}` +
    (type === "audio"
      ? `<effect>${tag("name", "Cross Fade (+3dB)")}${tag("effectid", "KGAudioTransCrossFade3dB")}${tag("effecttype", "transition")}${tag("mediatype", "audio")}</effect>`
      : kind === "dip-black" || kind === "dip-white"
        ? dip(kind === "dip-black" ? 0 : 255)
        : `<effect>${tag("name", "Cross Dissolve")}${tag("effectid", "Cross Dissolve")}${tag("effectcategory", "Dissolve")}${tag("effecttype", "transition")}${tag("mediatype", "video")}</effect>`) +
    `</transitionitem>`;

  /** One track element; `kind` decides whether this lane carries pictures or sound. */
  const trackXml = (
    lane: Placed[],
    kind: "video" | "audio",
    trackNo: number,
    flags: { enabled: boolean; locked: boolean },
  ) => {
    let body = "";
    let index = 0;
    for (const { item: c, fadeFromPrev, fadeToNext } of lane) {
      const a = assetOf(s, c);
      if (fadeFromPrev)
        body += transition(c.start, c.start + fadeFromPrev, kind, c.transition?.kind);
      const id = `clipitem-${nextId++}`;
      const ids = clipIds.get(c.id) ?? {};
      ids[kind] = id;
      clipIds.set(c.id, ids);
      index++;
      links.push({ id, media: kind, track: trackNo, index, item: c.id });
      const inF = a.kind === "image" ? 0 : Math.round(c.sourceIn * fps);
      // Keyframed values export as their value at the clip's start (noted for the person).
      const opacity = propAt(c, "opacity", c.start),
        volume = propAt(c, "volume", c.start);
      const filters =
        kind === "video"
          ? opacity < 1
            ? filter("Opacity", "opacity", "video", "opacity", opacity * 100, 100)
            : ""
          : volume !== 1
            ? filter("Audio Levels", "audiolevels", "audio", "level", volume, 3.98109)
            : "";
      body +=
        `<clipitem id="${id}">${tag("name", a.name)}${tag("enabled", "TRUE")}${tag("duration", c.frames)}${rate}` +
        `${tag("start", fadeFromPrev ? -1 : c.start)}${tag("end", fadeToNext ? -1 : end(c))}` +
        `${tag("in", inF)}${tag("out", inF + c.frames)}` +
        fileFor(a, c.frames) +
        (kind === "audio"
          ? `<sourcetrack>${tag("mediatype", "audio")}${tag("trackindex", 1)}</sourcetrack>`
          : "") +
        filters +
        `@@links:${c.id}@@</clipitem>`;
    }
    return `<track>${body}${tag("enabled", flags.enabled ? "TRUE" : "FALSE")}${tag("locked", flags.locked ? "TRUE" : "FALSE")}</track>`;
  };

  const track = (t: TrackId) => s.tracks.find((x) => x.id === t)!;
  const visual = (c: Item) => !c.title;
  // Video: V1 (bottom) to V3, each split into lanes if clips overlap.
  const videoTracks: string[] = [];
  for (const t of ["V1", "V2", "V3"] as const)
    for (const lane of lanes(s, t, visual))
      videoTracks.push(
        trackXml(lane, "video", videoTracks.length + 1, {
          enabled: !track(t).hidden,
          locked: track(t).locked,
        }),
      );
  // Audio: each video track's sound first (linked to its pictures), then A1–A3.
  const audioTracks: string[] = [];
  const sound = (c: Item) => !c.title && assetOf(s, c).hasAudio;
  for (const t of ["V1", "V2", "V3", "A1", "A2", "A3"] as const)
    for (const lane of lanes(s, t, sound))
      audioTracks.push(
        trackXml(lane, "audio", audioTracks.length + 1, {
          enabled: trackHeard(s, t),
          locked: track(t).locked,
        }),
      );

  // Links keep each clip's picture and sound together in the editor.
  const linkXml = (itemId: string) =>
    links
      .filter((l) => l.item === itemId)
      .map(
        (l) =>
          `<link>${tag("linkclipref", l.id)}${tag("mediatype", l.media)}${tag("trackindex", l.track)}${tag("clipindex", l.index)}</link>`,
      )
      .join("");
  const withLinks = (x: string) =>
    x.replace(/@@links:([^@]+)@@/g, (_, itemId: string) =>
      links.filter((l) => l.item === itemId).length > 1 ? linkXml(itemId) : "",
    );

  // Titles become markers carrying their text; what else doesn't carry over is reported.
  const markers: string[] = [];
  for (const c of s.items) {
    if (!c.title) continue;
    const first =
      c.title.text
        .split("\n")
        .find((l) => l.trim())
        ?.trim() ?? "Title";
    markers.push(
      `<marker>${tag("name", first.slice(0, 80))}${tag("comment", `Title (${c.track}): ${c.title.text.replace(/\n/g, " / ")}`)}${tag("in", c.start)}${tag("out", end(c))}</marker>`,
    );
  }
  notes.push(...notCarried(s, { levels: true, dips: true }));
  // Timeline markers keep their name, comment and range; the XML has no field for colour.
  for (const m of sortMarkers(s.markers ?? [])) {
    const comment = m.comment?.replace(/\r?\n/g, " / ") ?? "";
    markers.push(
      `<marker>${tag("name", m.name.slice(0, 80) || "Marker")}${tag("comment", comment)}${tag("in", m.frame)}${tag("out", m.duration ? markerEnd(m) : -1)}</marker>`,
    );
  }
  if (s.markers?.length)
    notes.push("Marker colours — the XML keeps marker names, comments and ranges only");
  // Notes become point markers (no out point), so review comments reach the editor too.
  for (const n of s.notes ?? []) {
    const first =
      n.text
        .split("\n")
        .find((l) => l.trim())
        ?.trim() ?? "Note";
    markers.push(
      `<marker>${tag("name", `${n.done ? "✓ " : ""}${first}`.slice(0, 80))}${tag("comment", `Note: ${n.text.replace(/\n/g, " / ")}`)}${tag("in", n.frame)}${tag("out", -1)}</marker>`,
    );
  }
  const clipsCount = s.items.filter((c) => !c.title).length;
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4">` +
    `<sequence id="sequence-1">${tag("name", s.name || "Sequence")}${tag("duration", total)}${rate}` +
    `<timecode>${rate}${tag("string", "00:00:00:00")}${tag("frame", 0)}${tag("displayformat", "NDF")}</timecode>` +
    `<media><video><format><samplecharacteristics>${rate}${tag("width", width)}${tag("height", height)}${tag("anamorphic", "FALSE")}${tag("pixelaspectratio", "square")}${tag("fielddominance", "none")}</samplecharacteristics></format>` +
    withLinks(videoTracks.join("")) +
    `</video><audio>${tag("numOutputChannels", 2)}<format><samplecharacteristics>${tag("depth", 16)}${tag("samplerate", 48000)}</samplecharacteristics></format>` +
    withLinks(audioTracks.join("")) +
    `</audio></media>${markers.join("")}</sequence></xmeml>\n`;
  return { xml, clips: clipsCount, notes };
}
