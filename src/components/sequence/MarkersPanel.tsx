import { useEffect, useId, useRef, useState } from "react";
import { download } from "@/lib/sequence/media";
import { MAX_SECONDS, type Sequence } from "@/lib/sequence/model";
import {
  MARKER_COLORS,
  MAX_MARKER_COMMENT,
  MAX_MARKER_NAME,
  type Marker,
  type MarkerColor,
  adjacentMarker,
  isMarkerColor,
  markerColor,
  markerRange,
  markersAsCsv,
  removeMarker,
  sortMarkers,
  updateMarker,
} from "@/lib/sequence/markers";
import { timecode } from "@/lib/sequence/notes";

/**
 * Timeline markers: name, colour, comment and range for each, a colour filter, jumping between
 * them, turning one into In/Out marks, and a CSV of the list. `focus` puts the cursor in a
 * marker's name (e.g. one just added).
 */
export function MarkersPanel({
  sequence,
  frame,
  focus,
  onFocused,
  change,
  onSeek,
  onAdd,
  onAddFromMarks,
  onMarkRange,
  onClose,
}: {
  sequence: Sequence;
  frame: number;
  focus: string | null;
  onFocused: () => void;
  /** Commit new markers; `key` lets typing in one field merge into one undo step. */
  change: (markers: Marker[] | undefined, key?: string) => void;
  onSeek: (frame: number) => void;
  onAdd: () => void;
  onAddFromMarks: () => void;
  onMarkRange: (m: Marker) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const fps = sequence.fps;
  const limit = MAX_SECONDS * fps;
  const markers = sortMarkers(sequence.markers ?? []);
  const [filter, setFilter] = useState<MarkerColor | "all">("all");
  const shown = filter === "all" ? markers : markers.filter((m) => m.color === filter);
  const names = useRef(new Map<string, HTMLInputElement>());
  const prev = adjacentMarker(shown, frame, -1),
    next = adjacentMarker(shown, frame, 1);
  const hasMarks = sequence.markIn !== undefined && sequence.markOut !== undefined;

  useEffect(() => {
    if (!focus) return;
    const el = names.current.get(focus);
    if (!el) {
      // A filtered-out marker can't take focus: show everything so it can.
      if (filter !== "all" && markers.some((m) => m.id === focus)) setFilter("all");
      return;
    }
    el.focus();
    el.select();
    el.scrollIntoView?.({ block: "nearest" });
    onFocused();
  }, [focus, onFocused, markers, filter]);

  const set = (list: Marker[] | undefined, key?: string) =>
    change(list?.length ? list : undefined, key);
  const patch = (m: Marker, p: Partial<Omit<Marker, "id">>, key?: string) =>
    set(updateMarker(markers, m.id, p, limit), key);
  const length = (m: Marker) => (m.duration ? `${timecode(m.duration, fps)} long` : "Point");
  const name = sequence.name || "Sequence";

  return (
    <section className="seq-autocap seq-notes seq-markers" aria-labelledby={`${uid}-h`}>
      <header>
        <h2 id={`${uid}-h`}>Markers</h2>
        <span className="seq-badge">
          {markers.length}
          {filter !== "all" ? ` · ${shown.length} ${markerColor(filter).label.toLowerCase()}` : ""}
        </span>
        <button type="button" aria-label="Close markers" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="seq-actions seq-notes-bar">
        <button
          type="button"
          className="seq-primary"
          title="Add a marker at the playhead (M)"
          onClick={onAdd}
        >
          ＋ Marker at {timecode(frame, fps)}
        </button>
        <button
          type="button"
          disabled={!hasMarks}
          title={
            hasMarks
              ? "Add a range marker covering the timeline In to Out"
              : "Mark an In and an Out on the timeline first"
          }
          onClick={onAddFromMarks}
        >
          ＋ From In/Out
        </button>
        <button
          type="button"
          disabled={!prev}
          aria-label="Previous marker"
          title="Previous marker (Alt+M)"
          onClick={() => prev && onSeek(prev.frame)}
        >
          ◀ Prev
        </button>
        <button
          type="button"
          disabled={!next}
          aria-label="Next marker"
          title="Next marker (Shift+M)"
          onClick={() => next && onSeek(next.frame)}
        >
          Next ▶
        </button>
        <label className="seq-autocap-check">
          Show{" "}
          <select
            aria-label="Show markers of colour"
            value={filter}
            onChange={(e) => {
              const v = e.target.value;
              setFilter(isMarkerColor(v) ? v : "all");
            }}
          >
            <option value="all">All colours</option>
            {MARKER_COLORS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label} ({markers.filter((m) => m.color === c.id).length})
              </option>
            ))}
          </select>
        </label>
        <span className="seq-notes-export">
          <button
            type="button"
            disabled={!markers.length}
            title="Name, description, In, Out, duration and colour for each marker"
            onClick={() =>
              download(
                new Blob([markersAsCsv(markers, fps)], { type: "text/csv" }),
                `${name.replace(/[^a-z0-9_-]/gi, "_")}-markers.csv`,
              )
            }
          >
            Download .csv
          </button>
        </span>
      </div>
      {shown.length ? (
        <ol className="seq-markers-list" aria-label="Timeline markers">
          {shown.map((m) => {
            const covers = m.duration
              ? frame >= m.frame && frame < m.frame + m.duration
              : frame === m.frame;
            return (
              <li
                key={m.id}
                className={covers ? "here" : ""}
                style={{ ["--marker" as string]: markerColor(m.color).hex }}
              >
                <div className="seq-marker-row">
                  <select
                    className="seq-marker-color"
                    aria-label={`Colour of ${m.name || "marker"}`}
                    value={m.color}
                    onChange={(e) =>
                      isMarkerColor(e.target.value) && patch(m, { color: e.target.value })
                    }
                  >
                    {MARKER_COLORS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="seq-cuttime"
                    title="Jump to this marker"
                    onClick={() => onSeek(m.frame)}
                  >
                    {timecode(m.frame, fps)}
                  </button>
                  <input
                    ref={(el) => {
                      if (el) names.current.set(m.id, el);
                      else names.current.delete(m.id);
                    }}
                    className="seq-marker-name"
                    aria-label={`Name of marker at ${timecode(m.frame, fps)}`}
                    maxLength={MAX_MARKER_NAME}
                    value={m.name}
                    placeholder="Marker name"
                    onChange={(e) => patch(m, { name: e.target.value }, `marker-name-${m.id}`)}
                  />
                  <button
                    type="button"
                    aria-label={`Delete marker ${m.name || timecode(m.frame, fps)}`}
                    onClick={() => set(removeMarker(markers, m.id))}
                  >
                    ✕
                  </button>
                </div>
                <textarea
                  aria-label={`Comment on marker ${m.name || timecode(m.frame, fps)}`}
                  placeholder="Comment (optional)"
                  rows={Math.min(3, Math.max(1, (m.comment ?? "").split("\n").length))}
                  maxLength={MAX_MARKER_COMMENT}
                  value={m.comment ?? ""}
                  onChange={(e) => patch(m, { comment: e.target.value }, `marker-comment-${m.id}`)}
                />
                <div className="seq-marker-row seq-marker-tools">
                  <span className="seq-subtle">{length(m)}</span>
                  <button
                    type="button"
                    disabled={frame < m.frame || frame + 1 - m.frame === (m.duration ?? 0)}
                    title="Make the marker end on the playhead frame"
                    onClick={() => patch(m, { duration: frame + 1 - m.frame })}
                  >
                    End here
                  </button>
                  {!!m.duration && (
                    <button
                      type="button"
                      title="Turn this range marker back into a point"
                      onClick={() => patch(m, { duration: 0 })}
                    >
                      Make point
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={m.frame === frame}
                    title="Move the marker's start to the playhead, keeping its length"
                    onClick={() => patch(m, { frame })}
                  >
                    Move here
                  </button>
                  {markerRange(m) && (
                    <button
                      type="button"
                      title="Set the timeline In and Out to this marker, for Lift, Extract or a three-point edit"
                      onClick={() => onMarkRange(m)}
                    >
                      Mark In/Out
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="seq-subtle">
          {markers.length
            ? "No markers of this colour."
            : "No markers yet. Move the playhead to a moment and press M (or ＋ Marker) to add one."}
        </p>
      )}
    </section>
  );
}
