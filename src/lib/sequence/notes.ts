// Timeline notes: pin a note to a moment of the sequence (a review comment, a to-do for the
// edit), jump between them, tick them off, and export them as a review list.
export interface Note {
  id: string;
  /** Timeline frame the note is pinned to. */
  frame: number;
  text: string;
  done?: boolean | undefined;
}
export const MAX_NOTES = 200;
export const MAX_NOTE_TEXT = 1000;

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `note-${Math.random().toString(36).slice(2)}`;

/** Notes in time order (stable for notes on the same frame). */
export const sortNotes = (notes: readonly Note[]) =>
  [...notes].sort((a, b) => a.frame - b.frame || a.id.localeCompare(b.id));

/** Add an empty note at `frame`; returns the new list and the note. */
export function addNote(notes: readonly Note[] = [], frame: number, text = "") {
  if (notes.length >= MAX_NOTES) throw new Error(`Limit: ${MAX_NOTES} notes per sequence.`);
  const note: Note = {
    id: newId(),
    frame: Math.max(0, Math.round(frame)),
    text: text.slice(0, MAX_NOTE_TEXT),
  };
  return { notes: sortNotes([...notes, note]), note };
}

export function updateNote(
  notes: readonly Note[] = [],
  id: string,
  patch: Partial<Omit<Note, "id">>,
) {
  return sortNotes(
    notes.map((n) => {
      if (n.id !== id) return n;
      const next: Note = { ...n, ...patch };
      next.frame = Math.max(0, Math.round(next.frame));
      next.text = next.text.slice(0, MAX_NOTE_TEXT);
      if (!next.done) delete next.done;
      return next;
    }),
  );
}

export const removeNote = (notes: readonly Note[] = [], id: string) =>
  notes.filter((n) => n.id !== id);

/** Move every note through a timeline remapping (e.g. after cuts or a frame-rate change). */
export const mapNotes = (
  notes: readonly Note[] | undefined,
  map: (frame: number) => number,
): Note[] | undefined =>
  notes?.length
    ? sortNotes(notes.map((n) => ({ ...n, frame: Math.max(0, Math.round(map(n.frame))) })))
    : undefined;

/** The nearest note strictly before / after `frame`, for navigation. */
export function adjacentNote(notes: readonly Note[] = [], frame: number, dir: -1 | 1) {
  const sorted = sortNotes(notes);
  return dir < 0
    ? sorted.filter((n) => n.frame < frame).at(-1)
    : sorted.find((n) => n.frame > frame);
}

/** Notes to show on the monitor at `frame`: those pinned within `window` frames before it. */
export const notesAt = (notes: readonly Note[] = [], frame: number, window: number) =>
  sortNotes(notes).filter((n) => !n.done && frame >= n.frame && frame - n.frame < window);

/** Validate stored notes: malformed ones are dropped, text trimmed to the limit. */
export function readNotes(value: unknown): Note[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = new Set<string>();
  const out: Note[] = [];
  for (const v of value.slice(0, MAX_NOTES)) {
    if (!v || typeof v !== "object") continue;
    const n = v as Record<string, unknown>;
    if (typeof n["id"] !== "string" || ids.has(n["id"]) || typeof n["text"] !== "string") continue;
    if (!Number.isInteger(n["frame"]) || (n["frame"] as number) < 0 || (n["frame"] as number) > 1e6)
      continue;
    ids.add(n["id"]);
    out.push({
      id: n["id"],
      frame: n["frame"] as number,
      text: n["text"].slice(0, MAX_NOTE_TEXT),
      ...(n["done"] === true ? { done: true } : {}),
    });
  }
  return out.length ? sortNotes(out) : undefined;
}

/** h:mm:ss:ff or mm:ss:ff timecode at `fps`. */
export function timecode(frame: number, fps: number) {
  const f = frame % fps,
    total = Math.floor(frame / fps),
    s = total % 60,
    m = Math.floor(total / 60) % 60,
    h = Math.floor(total / 3600);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${h ? `${h}:` : ""}${p(m)}:${p(s)}:${p(f)}`;
}

/** A plain-text review list, one line per note in time order. */
export function notesAsText(name: string, notes: readonly Note[] = [], fps: number) {
  const lines = sortNotes(notes).map(
    (n) =>
      `${timecode(n.frame, fps)}  ${n.done ? "[done] " : ""}${n.text.trim().replace(/\s*\n\s*/g, " / ") || "(empty)"}`,
  );
  return `Notes — ${name}\n${lines.length ? lines.join("\n") : "(no notes)"}\n`;
}
