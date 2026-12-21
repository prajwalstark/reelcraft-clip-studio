// Timeline markers: named, coloured flags on the sequence, either at one frame or spanning a
// range. Unlike notes (review to-dos), markers structure the edit itself: chapters, beats, music
// hits, sections to cut. Jump between them, turn one into In/Out marks, and export the list as
// CSV for a spreadsheet, a producer or another editor.

export const MARKER_COLORS = [
  { id: "green", label: "Green", hex: "#4cc76b" },
  { id: "red", label: "Red", hex: "#ef5350" },
  { id: "purple", label: "Purple", hex: "#a77bf3" },
  { id: "orange", label: "Orange", hex: "#ff9a3c" },
  { id: "yellow", label: "Yellow", hex: "#f2d54a" },
  { id: "white", label: "White", hex: "#e8eaef" },
  { id: "blue", label: "Blue", hex: "#4f8ff7" },
  { id: "cyan", label: "Cyan", hex: "#3fd0d9" },
] as const;
export type MarkerColor = (typeof MARKER_COLORS)[number]["id"];
export const isMarkerColor = (v: unknown): v is MarkerColor =>
  MARKER_COLORS.some((c) => c.id === v);
export const markerColor = (id: MarkerColor) => MARKER_COLORS.find((c) => c.id === id)!;

export interface Marker {
  id: string;
  /** First frame the marker covers. */
  frame: number;
  /** Length in frames for a range marker; absent for a point marker. */
  duration?: number | undefined;
  name: string;
  comment?: string | undefined;
  color: MarkerColor;
}
export const MAX_MARKERS = 200;
export const MAX_MARKER_NAME = 120;
export const MAX_MARKER_COMMENT = 1000;

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `marker-${Math.random().toString(36).slice(2)}`;

/** The frame just after the marker (its own frame for a point marker). */
export const markerEnd = (m: Marker) => m.frame + (m.duration ?? 0);

/** Markers in time order (stable for markers on the same frame). */
export const sortMarkers = (markers: readonly Marker[]) =>
  [...markers].sort((a, b) => a.frame - b.frame || a.id.localeCompare(b.id));

/** Clamp a marker into 0..limit (limit = the sequence's frame limit) and tidy its fields. */
function settle(m: Marker, limit: number): Marker {
  const frame = Math.min(Math.max(0, Math.round(m.frame)), Math.max(0, limit - 1));
  const duration = Math.min(Math.max(0, Math.round(m.duration ?? 0)), limit - frame);
  const next: Marker = {
    id: m.id,
    frame,
    name: m.name.slice(0, MAX_MARKER_NAME),
    color: isMarkerColor(m.color) ? m.color : "green",
  };
  if (duration > 0) next.duration = duration;
  const comment = m.comment?.slice(0, MAX_MARKER_COMMENT);
  if (comment) next.comment = comment;
  return next;
}

/**
 * "Marker N": one more than the number of markers, or than the highest "Marker N" if that's
 * higher, so renaming or deleting markers never repeats a default name.
 */
function nextName(markers: readonly Marker[]) {
  let n = markers.length;
  for (const m of markers) {
    const hit = /^Marker (\d+)$/.exec(m.name);
    if (hit) n = Math.max(n, Number(hit[1]));
  }
  return `Marker ${n + 1}`;
}

/**
 * Add a marker at `frame` (a range marker when `duration` > 0). Without a colour it takes the
 * colour of the nearest marker at or before it, so a run of "chapter" markers added left to
 * right stays one colour.
 */
export function addMarker(
  markers: readonly Marker[] = [],
  frame: number,
  limit: number,
  opts: {
    name?: string | undefined;
    color?: MarkerColor | undefined;
    duration?: number | undefined;
    comment?: string | undefined;
  } = {},
) {
  if (markers.length >= MAX_MARKERS) throw new Error(`Limit: ${MAX_MARKERS} markers per sequence.`);
  if (frame >= limit) throw new Error("Markers have to be inside the 3-minute sequence limit.");
  const marker = settle(
    {
      id: newId(),
      frame,
      duration: opts.duration,
      name: opts.name ?? nextName(markers),
      comment: opts.comment,
      color: opts.color ?? adjacentMarker(markers, frame + 1, -1)?.color ?? "green",
    },
    limit,
  );
  return { markers: sortMarkers([...markers, marker]), marker };
}

/** The marker that starts exactly at `frame`, if any (M on it edits it instead of adding). */
export const markerAt = (markers: readonly Marker[] = [], frame: number) =>
  sortMarkers(markers).find((m) => m.frame === frame);

/** Markers whose range covers `frame` (point markers only on their own frame). */
export const markersCovering = (markers: readonly Marker[] = [], frame: number) =>
  sortMarkers(markers).filter((m) =>
    m.duration ? frame >= m.frame && frame < markerEnd(m) : frame === m.frame,
  );

export function updateMarker(
  markers: readonly Marker[] = [],
  id: string,
  patch: Partial<Omit<Marker, "id">>,
  limit: number,
) {
  return sortMarkers(markers.map((m) => (m.id === id ? settle({ ...m, ...patch }, limit) : m)));
}

export const removeMarker = (markers: readonly Marker[] = [], id: string) =>
  markers.filter((m) => m.id !== id);

/**
 * Move every marker through a timeline remapping (a frame-rate change, smart cut). Both ends move,
 * so a range marker over removed footage shrinks, and one that vanishes becomes a point marker.
 */
export const mapMarkers = (
  markers: readonly Marker[] | undefined,
  map: (frame: number) => number,
): Marker[] | undefined =>
  markers?.length
    ? sortMarkers(
        markers.map((m) => {
          const frame = Math.max(0, Math.round(map(m.frame)));
          const next: Marker = { ...m, frame };
          delete next.duration;
          if (m.duration) {
            const duration = Math.round(map(markerEnd(m))) - frame;
            if (duration > 0) next.duration = duration;
          }
          return next;
        }),
      )
    : undefined;

/** The nearest marker strictly before / after `frame`, for navigation. */
export function adjacentMarker(markers: readonly Marker[] = [], frame: number, dir: -1 | 1) {
  const sorted = sortMarkers(markers);
  return dir < 0
    ? sorted.filter((m) => m.frame < frame).at(-1)
    : sorted.find((m) => m.frame > frame);
}

/**
 * Timeline In/Out marks for a range marker (Out is inclusive, as the timeline marks are), so it
 * can be lifted, extracted or filled with a three-point edit. Point markers have no range.
 */
export const markerRange = (m: Marker) =>
  m.duration ? { markIn: m.frame, markOut: markerEnd(m) - 1 } : null;

/** Validate stored markers: malformed ones are dropped, the rest clamped to the limit. */
export function readMarkers(value: unknown, limit: number): Marker[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = new Set<string>();
  const out: Marker[] = [];
  for (const v of value.slice(0, MAX_MARKERS)) {
    if (!v || typeof v !== "object") continue;
    const m = v as Record<string, unknown>;
    const frame = m["frame"],
      duration = m["duration"];
    if (typeof m["id"] !== "string" || !m["id"] || ids.has(m["id"])) continue;
    if (typeof m["name"] !== "string") continue;
    if (!Number.isInteger(frame) || (frame as number) < 0 || (frame as number) >= limit) continue;
    if (duration !== undefined && (!Number.isInteger(duration) || (duration as number) < 0))
      continue;
    ids.add(m["id"]);
    out.push(
      settle(
        {
          id: m["id"],
          frame: frame as number,
          duration: duration as number | undefined,
          name: m["name"],
          comment: typeof m["comment"] === "string" ? m["comment"] : undefined,
          color: isMarkerColor(m["color"]) ? m["color"] : "green",
        },
        limit,
      ),
    );
  }
  return out.length ? sortMarkers(out) : undefined;
}

/** HH:MM:SS:FF, always with hours, for interchange. */
export function fullTimecode(frame: number, fps: number) {
  const p = (n: number) => String(n).padStart(2, "0");
  const total = Math.floor(frame / fps);
  return `${p(Math.floor(total / 3600))}:${p(Math.floor(total / 60) % 60)}:${p(total % 60)}:${p(frame % fps)}`;
}

/**
 * One CSV cell: quoted when needed, and text that a spreadsheet would run as a formula
 * (starting with = + - @, a tab or a carriage return) is prefixed with an apostrophe.
 */
export function csvCell(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * The marker list as CSV (RFC 4180, CRLF), with the columns editors exchange marker lists in:
 * name, description, In, Out, duration and colour. Out is the last frame the marker covers.
 */
export function markersAsCsv(markers: readonly Marker[] = [], fps: number) {
  const rows = [["Marker Name", "Description", "In", "Out", "Duration", "Color"]];
  for (const m of sortMarkers(markers)) {
    const length = Math.max(1, m.duration ?? 0);
    rows.push([
      m.name,
      (m.comment ?? "").replace(/\r\n?/g, "\n"),
      fullTimecode(m.frame, fps),
      fullTimecode(m.frame + length - 1, fps),
      fullTimecode(m.duration ?? 0, fps),
      markerColor(m.color).label,
    ]);
  }
  return `${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
