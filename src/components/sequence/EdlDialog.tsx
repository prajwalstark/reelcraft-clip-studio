import { useEffect, useId, useRef, useState } from "react";
import { zipSync, strToU8 } from "fflate";
import { toast } from "sonner";
import {
  DEFAULT_EDL,
  type EdlOptions,
  type ReelMode,
  edlClips,
  edlTracks,
  sequenceToEdl,
} from "@/lib/sequence/edl";
import { download } from "@/lib/sequence/media";
import {
  type Sequence,
  type TrackId,
  TRACK_IDS,
  trackHeard,
  videoTrack,
} from "@/lib/sequence/model";

const PREF = "reelcraft.seq-edl";
type Saved = Omit<EdlOptions, "tracks">;
function saved(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(PREF) ?? "null") as Partial<Saved> | null;
    return {
      sound: typeof v?.sound === "boolean" ? v.sound : DEFAULT_EDL.sound,
      startHour: v?.startHour === 0 ? 0 : 1,
      reels: v?.reels === "file" ? "file" : "ax",
      markers: typeof v?.markers === "boolean" ? v.markers : DEFAULT_EDL.markers,
    };
  } catch {
    return { ...DEFAULT_EDL };
  }
}

/**
 * Export CMX 3600 EDLs: one file per track (an EDL holds a single track), zipped when there are
 * several.
 */
export function EdlDialog({ sequence, onClose }: { sequence: Sequence; onClose: () => void }) {
  const uid = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const available = edlTracks(sequence);
  const shown = (t: TrackId) => {
    const track = sequence.tracks.find((x) => x.id === t)!;
    return videoTrack(t) ? !track.hidden : trackHeard(sequence, t);
  };
  const [tracks, setTracks] = useState<TrackId[]>(() => {
    const on = available.filter(shown);
    return on.length ? on : available;
  });
  const [o, setO] = useState<Saved>(saved);
  const set = (patch: Partial<Saved>) => {
    const next = { ...o, ...patch };
    setO(next);
    try {
      localStorage.setItem(PREF, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("input:not(:disabled), button")?.focus();
  }, []);
  const chosen = tracks.filter((t) => available.includes(t));
  const hasMarkers = !!sequence.markers?.length;

  const save = () => {
    try {
      const r = sequenceToEdl(sequence, { ...o, tracks: chosen });
      const base = (sequence.name || "Sequence").replace(/[^a-z0-9_-]/gi, "_");
      if (r.files.length === 1) {
        const f = r.files[0]!;
        download(new Blob([f.text], { type: "text/plain" }), f.name);
      } else {
        const zip = zipSync(Object.fromEntries(r.files.map((f) => [f.name, strToU8(f.text)])));
        download(new Blob([zip as BlobPart], { type: "application/zip" }), `${base}-EDL.zip`);
      }
      const events = r.files.reduce((n, f) => n + f.events, 0);
      toast.success(
        `Exported ${r.files.length === 1 ? `an EDL of ${r.files[0]!.track}` : `${r.files.length} EDLs (${r.files.map((f) => f.track).join(", ")})`} with ${events} event${events === 1 ? "" : "s"}.`,
        {
          description: [
            r.files.length === 1
              ? "Import it into your editor, then relink the media when asked."
              : "Import each into your editor (each track becomes its own sequence), then relink the media when asked.",
            ...(r.notes.length ? ["Not carried over:", ...r.notes.map((n) => `• ${n}`)] : []),
          ].join("\n"),
          duration: 12000,
          className: "seq-toast-multiline",
        },
      );
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="seq-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-h`}
        className="seq-dialog seq-edl"
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <h2 id={`${uid}-h`}>Export EDL</h2>
        <p className="seq-subtle">
          CMX 3600 edit decision lists for Premiere Pro, DaVinci Resolve, Avid and other editors. An
          EDL holds one track, so each track is its own file.
        </p>
        <fieldset>
          <legend>Tracks</legend>
          <div className="seq-edl-tracks">
            {TRACK_IDS.map((t) => {
              const n = edlClips(sequence, t).length;
              return (
                <label key={t} className={n ? "" : "unavailable"}>
                  <input
                    type="checkbox"
                    checked={chosen.includes(t)}
                    disabled={!n}
                    onChange={(e) =>
                      setTracks(e.target.checked ? [...tracks, t] : tracks.filter((x) => x !== t))
                    }
                  />
                  <span>
                    {t}
                    <small>
                      {" "}
                      · {n ? `${n} clip${n === 1 ? "" : "s"}` : "empty"}
                      {n && !shown(t) ? (videoTrack(t) ? ", hidden" : ", not heard") : ""}
                    </small>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <fieldset>
          <legend>Options</legend>
          <label>
            <input
              type="checkbox"
              checked={o.sound}
              onChange={(e) => set({ sound: e.target.checked })}
            />
            <span>
              Video clips&apos; sound with their pictures
              <small> · AA/V events</small>
            </span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={o.markers && hasMarkers}
              disabled={!hasMarkers}
              onChange={(e) => set({ markers: e.target.checked })}
            />
            <span>
              Markers as locators
              <small> · {hasMarkers ? "names and colours" : "no markers"}</small>
            </span>
          </label>
          <label className="seq-field">
            Timecode starts at
            <select
              value={o.startHour}
              onChange={(e) => set({ startHour: e.target.value === "0" ? 0 : 1 })}
            >
              <option value={1}>01:00:00:00 (broadcast, Resolve)</option>
              <option value={0}>00:00:00:00 (Premiere Pro default)</option>
            </select>
          </label>
          <label className="seq-field">
            Reel names
            <select value={o.reels} onChange={(e) => set({ reels: e.target.value as ReelMode })}>
              <option value="ax">AX, with clip names (Premiere Pro, Resolve)</option>
              <option value="file">From file names, 8 characters (Avid, tape)</option>
            </select>
          </label>
        </fieldset>
        <p className="seq-subtle">
          Cuts and crossfades come across, with each clip&apos;s source timecode counted from the
          start of its file. Titles, effects, motion, grades and levels don&apos;t: the toast lists
          what to redo.
        </p>
        <div className="seq-actions seq-dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="seq-primary" disabled={!chosen.length} onClick={save}>
            {chosen.length > 1 ? `Download ${chosen.length} EDLs (.zip)` : "Download .edl"}
          </button>
        </div>
      </div>
    </div>
  );
}
