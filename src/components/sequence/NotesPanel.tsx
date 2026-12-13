import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { download } from "@/lib/sequence/media";
import type { Sequence } from "@/lib/sequence/model";
import {
  MAX_NOTE_TEXT,
  type Note,
  adjacentNote,
  notesAsText,
  removeNote,
  sortNotes,
  timecode,
  updateNote,
} from "@/lib/sequence/notes";

/**
 * Notes pinned to moments of the timeline: edit, tick off, delete, jump between them and take
 * them away as a review list. `focus` puts the cursor in a note (e.g. one just added).
 */
export function NotesPanel({
  sequence,
  frame,
  focus,
  onFocused,
  change,
  onSeek,
  onAdd,
  onClose,
}: {
  sequence: Sequence;
  frame: number;
  focus: string | null;
  onFocused: () => void;
  /** Commit new notes; `key` lets typing in one note merge into one undo step. */
  change: (notes: Note[] | undefined, key?: string) => void;
  onSeek: (frame: number) => void;
  onAdd: () => void;
  onClose: () => void;
}) {
  const uid = useId();
  const notes = sortNotes(sequence.notes ?? []);
  const [showDone, setShowDone] = useState(true);
  const shown = notes.filter((n) => showDone || !n.done);
  const fields = useRef(new Map<string, HTMLTextAreaElement>());
  const fps = sequence.fps;
  const prev = adjacentNote(notes, frame, -1),
    next = adjacentNote(notes, frame, 1);
  const open = notes.filter((n) => !n.done).length;

  useEffect(() => {
    if (!focus) return;
    const el = fields.current.get(focus);
    if (!el) return;
    el.focus();
    el.scrollIntoView?.({ block: "nearest" });
    onFocused();
  }, [focus, onFocused, notes.length]);

  const set = (list: Note[] | undefined, key?: string) =>
    change(list?.length ? list : undefined, key);
  const text = notesAsText(sequence.name || "Sequence", notes, fps);

  return (
    <section className="seq-autocap seq-notes" aria-labelledby={`${uid}-h`}>
      <header>
        <h2 id={`${uid}-h`}>Notes</h2>
        <span className="seq-badge">
          {open} open{notes.length > open ? ` · ${notes.length - open} done` : ""}
        </span>
        <button type="button" aria-label="Close notes" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="seq-actions seq-notes-bar">
        <button type="button" className="seq-primary" onClick={onAdd}>
          ＋ Note at {timecode(frame, fps)}
        </button>
        <button
          type="button"
          disabled={!prev}
          aria-label="Previous note"
          onClick={() => prev && onSeek(prev.frame)}
        >
          ◀ Prev
        </button>
        <button
          type="button"
          disabled={!next}
          aria-label="Next note"
          onClick={() => next && onSeek(next.frame)}
        >
          Next ▶
        </button>
        <label className="seq-autocap-check">
          <input
            type="checkbox"
            checked={showDone}
            onChange={(e) => setShowDone(e.target.checked)}
          />
          Show done
        </label>
        <span className="seq-notes-export">
          <button
            type="button"
            disabled={!notes.length}
            onClick={() =>
              void navigator.clipboard
                ?.writeText(text)
                .then(() => toast.success("Notes copied."))
                .catch(() => toast.error("Couldn't copy — use Download instead."))
            }
          >
            Copy
          </button>
          <button
            type="button"
            disabled={!notes.length}
            onClick={() =>
              download(
                new Blob([text], { type: "text/plain" }),
                `${(sequence.name || "Sequence").replace(/[^a-z0-9_-]/gi, "_")}-notes.txt`,
              )
            }
          >
            Download .txt
          </button>
        </span>
      </div>
      {shown.length ? (
        <ol className="seq-notes-list" aria-label="Timeline notes">
          {shown.map((n) => (
            <li key={n.id} className={`${n.done ? "done" : ""} ${frame === n.frame ? "here" : ""}`}>
              <button
                type="button"
                className="seq-cuttime"
                title="Jump to this note"
                onClick={() => onSeek(n.frame)}
              >
                {timecode(n.frame, fps)}
              </button>
              <textarea
                ref={(el) => {
                  if (el) fields.current.set(n.id, el);
                  else fields.current.delete(n.id);
                }}
                aria-label={`Note at ${timecode(n.frame, fps)}`}
                placeholder="What should change here?"
                rows={Math.min(4, Math.max(1, n.text.split("\n").length))}
                maxLength={MAX_NOTE_TEXT}
                value={n.text}
                onChange={(e) =>
                  set(updateNote(notes, n.id, { text: e.target.value }), `note-${n.id}`)
                }
              />
              <label className="seq-note-done">
                <input
                  type="checkbox"
                  checked={!!n.done}
                  onChange={(e) => set(updateNote(notes, n.id, { done: e.target.checked }))}
                />
                Done
              </label>
              <button
                type="button"
                className="seq-note-move"
                title="Move this note to the playhead"
                disabled={n.frame === frame}
                onClick={() => set(updateNote(notes, n.id, { frame }))}
              >
                Move here
              </button>
              <button
                type="button"
                aria-label={`Delete note at ${timecode(n.frame, fps)}`}
                onClick={() => set(removeNote(notes, n.id))}
              >
                ✕
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="seq-subtle">
          {notes.length
            ? "All notes are done."
            : "No notes yet. Move the playhead to a moment and press N (or ＋ Note) to pin one."}
        </p>
      )}
    </section>
  );
}
