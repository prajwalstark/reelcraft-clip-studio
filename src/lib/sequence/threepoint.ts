/**
 * Three-point editing: mark a range in the source (In/Out) and a point or range on the timeline
 * (In/Out, or the playhead), then Insert or Overwrite. Any three of the four points decide the
 * edit; lift and extract remove the timeline's marked range.
 */
import {
  MAX_SECONDS,
  addItem,
  assertEditable,
  cleanSequenceMarks,
  cleanSourceMarks,
  cleanTransitions,
  deleteItem,
  end,
  patchItem,
  splitItem,
  videoTrack,
  type Asset,
  type Sequence,
  type TrackId,
} from "./model";

export interface EditPlan {
  assetId: string;
  track: TrackId;
  /** First frame on the timeline. */
  start: number;
  frames: number;
  /** Seconds into the source. */
  sourceIn: number;
  /** How the points were used (e.g. a backtimed edit), for the confirmation message. */
  notes: string[];
}

const LIMIT = (s: Sequence) => MAX_SECONDS * s.fps;
const STILL_SECONDS = 5;
const media = (a: Asset) => a.kind === "video" || a.kind === "audio";
const tc = (s: Sequence, frame: number) => {
  const f = Math.max(0, Math.round(frame)),
    secs = Math.floor(f / s.fps);
  return `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}:${String(f % s.fps).padStart(2, "0")}`;
};
const seconds = (v: number) => `${v.toFixed(2)} s`;

/** The track an edit of `a` goes on: the video target for video and images, else the audio one. */
export function targetTrack(s: Sequence, a: Asset): TrackId {
  return a.kind === "audio" ? (s.targets?.audio ?? "A1") : (s.targets?.video ?? "V1");
}

export function setTarget(s: Sequence, track: TrackId): Sequence {
  return {
    ...s,
    targets: { ...s.targets, [videoTrack(track) ? "video" : "audio"]: track },
  };
}

/** Set or clear (`null`) a source's In and Out marks (seconds). */
export function setSourceMarks(
  s: Sequence,
  assetId: string,
  patch: { markIn?: number | null; markOut?: number | null },
): Sequence {
  const a = s.assets.find((x) => x.id === assetId);
  if (!a) throw new Error("Media not found.");
  if (!media(a))
    throw new Error("Stills have no In and Out: their length comes from the timeline.");
  let markIn = patch.markIn === undefined ? a.markIn : (patch.markIn ?? undefined),
    markOut = patch.markOut === undefined ? a.markOut : (patch.markOut ?? undefined);
  // A new mark on the wrong side of the other one replaces it (as in other editors).
  if (markIn !== undefined && markOut !== undefined && markOut <= markIn) {
    if (patch.markIn !== undefined) markOut = undefined;
    else markIn = undefined;
  }
  const next = cleanSourceMarks({ ...a, markIn, markOut });
  return { ...s, assets: s.assets.map((x) => (x.id === assetId ? next : x)) };
}

/** Set or clear (`null`) the timeline's In and Out marks (frames; Out is the last frame). */
export function setSequenceMarks(
  s: Sequence,
  patch: { markIn?: number | null; markOut?: number | null },
): Sequence {
  let markIn = patch.markIn === undefined ? s.markIn : (patch.markIn ?? undefined),
    markOut = patch.markOut === undefined ? s.markOut : (patch.markOut ?? undefined);
  if (markIn !== undefined && markOut !== undefined && markOut < markIn) {
    if (patch.markIn !== undefined) markOut = undefined;
    else markIn = undefined;
  }
  const marks = cleanSequenceMarks(s, {
    markIn: markIn === undefined ? undefined : Math.round(markIn),
    markOut: markOut === undefined ? undefined : Math.round(markOut),
  });
  const { markIn: _i, markOut: _o, ...rest } = s;
  return { ...rest, ...marks };
}

/** Work out where and how long an edit of `assetId` is, from the marks and the playhead. */
export function planEdit(s: Sequence, assetId: string, playhead: number): EditPlan {
  const a = s.assets.find((x) => x.id === assetId);
  if (!a) throw new Error("Choose a source in the media bin first.");
  const fps = s.fps,
    notes: string[] = [];
  const track = targetTrack(s, a);
  const tIn = s.markIn,
    tOut = s.markOut;
  const sIn = media(a) ? a.markIn : undefined,
    sOut = media(a) ? a.markOut : undefined;
  let start: number, frames: number, sourceIn: number;
  if (tIn !== undefined && tOut !== undefined) {
    // The timeline range sets the length.
    start = tIn;
    frames = tOut - tIn + 1;
    if (!media(a)) sourceIn = 0;
    else if (sIn !== undefined) {
      sourceIn = sIn;
      if (sOut !== undefined && Math.round((sOut - sIn) * fps) !== frames)
        notes.push("the timeline In and Out set the length, so the source Out was ignored");
    } else if (sOut !== undefined) {
      sourceIn = sOut - frames / fps;
      notes.push("backtimed from the source Out");
    } else sourceIn = 0;
  } else {
    sourceIn = media(a) ? (sIn ?? 0) : 0;
    frames = media(a)
      ? Math.floor(((sOut ?? a.duration) - sourceIn) * fps + 1e-6)
      : STILL_SECONDS * fps;
    if (tOut !== undefined) {
      start = tOut + 1 - frames;
      notes.push("backtimed from the timeline Out");
    } else start = tIn ?? Math.max(0, Math.round(playhead));
  }
  if (frames < 1) throw new Error("The marked source range is shorter than one frame.");
  if (sourceIn < -1e-6)
    throw new Error(
      `Not enough media: the timeline range needs ${seconds(frames / fps)} before the source Out, but it's only ${seconds(sOut ?? 0)} into ${a.name}.`,
    );
  sourceIn = Math.max(0, sourceIn);
  if (media(a) && sourceIn + frames / fps > a.duration + 0.001)
    throw new Error(
      `Not enough media: the timeline range needs ${seconds(frames / fps)} but ${a.name} has ${seconds(a.duration - sourceIn)} from the source In.`,
    );
  if (start < 0)
    throw new Error(
      `The edit would start before the beginning of the sequence (backtimed ${seconds(frames / fps)} from ${tc(s, (tOut ?? 0) + 1)}).`,
    );
  if (start + frames > LIMIT(s)) throw new Error(`Sequence limit: ${MAX_SECONDS} seconds.`);
  return { assetId, track, start, frames, sourceIn, notes };
}

/** Split every clip on `tracks` that crosses `frame`, so nothing straddles it. */
function cutAt(s: Sequence, tracks: TrackId[], frame: number): Sequence {
  for (const c of [...s.items])
    if (tracks.includes(c.track) && c.start < frame && end(c) > frame)
      s = splitItem(s, c.id, frame);
  return s;
}

/** Unlocked tracks: the ones an insert or extract keeps in sync. */
const unlocked = (s: Sequence) => s.tracks.filter((t) => !t.locked).map((t) => t.id);

/** Remove everything on `tracks` within [from, to), splitting clips at the edges. */
function clear(s: Sequence, tracks: TrackId[], from: number, to: number): Sequence {
  s = cutAt(cutAt(s, tracks, from), tracks, to);
  for (const c of [...s.items])
    if (tracks.includes(c.track) && c.start >= from && end(c) <= to) s = deleteItem(s, c.id);
  return s;
}

/** Move every clip on `tracks` that starts at or after `from` by `by` frames. */
function shift(s: Sequence, tracks: TrackId[], from: number, by: number): Sequence {
  return cleanTransitions({
    ...s,
    items: s.items.map((c) =>
      tracks.includes(c.track) && c.start >= from ? { ...c, start: c.start + by } : c,
    ),
  });
}

/** Put the planned clip in place (its track is already clear there). */
function place(s: Sequence, plan: EditPlan): Sequence {
  s = addItem(s, plan.assetId, plan.track, plan.start);
  const id = s.items.at(-1)!.id;
  return patchItem(s, id, { frames: plan.frames, sourceIn: plan.sourceIn, start: plan.start });
}

/** Overwrite: the clip replaces whatever is on its track for its length. Nothing else moves. */
export function overwriteEdit(s: Sequence, plan: EditPlan): Sequence {
  assertEditable(s, plan.track);
  if (s.items.length >= 200) throw new Error("Limit: 200 clips per sequence.");
  return place(clear(s, [plan.track], plan.start, plan.start + plan.frames), plan);
}

/**
 * Insert: everything from the edit point on moves later by the clip's length, on every unlocked
 * track so picture and sound stay in sync. Clips crossing the point are split.
 */
export function insertEdit(s: Sequence, plan: EditPlan): Sequence {
  assertEditable(s, plan.track);
  if (s.items.length >= 200) throw new Error("Limit: 200 clips per sequence.");
  const tracks = unlocked(s);
  const after = s.items.filter((c) => tracks.includes(c.track) && end(c) > plan.start);
  if (after.length && Math.max(...after.map(end)) + plan.frames > LIMIT(s))
    throw new Error(
      `Inserting ${seconds(plan.frames / s.fps)} would push clips past the ${MAX_SECONDS}-second limit. Use Overwrite, or make room first.`,
    );
  s = cutAt(s, tracks, plan.start);
  s = shift(s, tracks, plan.start, plan.frames);
  return place(s, plan);
}

/** The timeline's marked range as [from, to) frames, or an error if it isn't complete. */
export function markedRange(s: Sequence): [number, number] {
  if (s.markIn === undefined || s.markOut === undefined)
    throw new Error("Mark an In and an Out on the timeline first (I and O, or Mark clip).");
  return [s.markIn, s.markOut + 1];
}

/** Lift: remove the marked range on every unlocked track, leaving a gap. */
export function liftRange(s: Sequence): Sequence {
  const [from, to] = markedRange(s);
  const next = clear(s, unlocked(s), from, to);
  if (next === s) throw new Error("Nothing to remove between the timeline In and Out.");
  return next;
}

/** Extract: remove the marked range on every unlocked track and close the gap. */
export function extractRange(s: Sequence): Sequence {
  const [from, to] = markedRange(s);
  const tracks = unlocked(s);
  const next = shift(clear(s, tracks, from, to), tracks, to, -(to - from));
  return setSequenceMarks(next, { markIn: null, markOut: null });
}

/** Mark the clip's span on the timeline (X). */
export function markClip(s: Sequence, itemId: string): Sequence {
  const c = s.items.find((x) => x.id === itemId);
  if (!c) throw new Error("Select a clip first.");
  return setSequenceMarks(s, { markIn: c.start, markOut: end(c) - 1 });
}
