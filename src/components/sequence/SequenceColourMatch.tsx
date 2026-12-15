import { ColourMatch, type MatchReference } from "@/components/reelforge/ColourMatch";
import { matchFrames, matchSummary } from "@/lib/reelforge/grading/match";
import { sampleImage, sampleTimes, sampleVideo } from "@/lib/reelforge/grading/sample";
import type { Files } from "@/lib/sequence/media";
import { assetOf, patchItem, videoTrack, type Item, type Sequence } from "@/lib/sequence/model";
import { timecode } from "@/lib/sequence/notes";

const pictureOf = (s: Sequence, c: Item) =>
  !c.title && videoTrack(c.track) && ["video", "image"].includes(assetOf(s, c).kind);
const hasLook = (c: Item | undefined) => !!c?.grade?.lookId && (c.grade.intensity ?? 0) > 0;
const nameOf = (s: Sequence, c: Item) =>
  `${assetOf(s, c).name} (${c.track} ${timecode(c.start, s.fps)})`;

/** Frames across the clip's used source range (stills: the image). */
async function framesOf(s: Sequence, files: Files, c: Item, signal: AbortSignal) {
  const a = assetOf(s, c);
  const file = files.get(a.id);
  if (!file) throw new Error(`Relink ${a.name} before matching colour.`);
  if (a.kind === "image") return sampleImage(file, signal);
  return sampleVideo(file, sampleTimes(c.sourceIn, c.sourceIn + c.frames / s.fps), signal);
}

/**
 * Colour match in Sequence Studio: match the selected clip to any other picture on the video
 * tracks, or to a still image. `apply` commits the new grade as one undo step.
 */
export function SequenceColourMatch({
  sequence,
  files,
  clip,
  apply,
}: {
  sequence: Sequence;
  files: Files;
  clip: Item;
  apply: (edit: (s: Sequence) => Sequence) => boolean;
}) {
  const options = sequence.items
    .filter((c) => c.id !== clip.id && pictureOf(sequence, c))
    .sort((a, b) => a.start - b.start || a.track.localeCompare(b.track))
    .map((c) => ({ id: c.id, label: nameOf(sequence, c) }));

  const onMatch = async (ref: MatchReference, amount: number, signal: AbortSignal) => {
    const s = sequence;
    const target = await framesOf(s, files, clip, signal);
    let refItem: Item | undefined;
    let reference;
    if (ref.kind === "image") reference = { frames: await sampleImage(ref.file, signal) };
    else {
      refItem = s.items.find((c) => c.id === ref.id);
      if (!refItem) throw new Error("That clip is no longer in the sequence.");
      reference = { frames: await framesOf(s, files, refItem, signal), grade: refItem.colorGrade };
    }
    signal.throwIfAborted();
    const grade = matchFrames({ frames: target, grade: clip.colorGrade }, reference, amount);
    const changed = JSON.stringify(grade ?? null) !== JSON.stringify(clip.colorGrade ?? null);
    if (changed) {
      // patchItem refuses locked tracks (commit reports that); a removed clip is a no-op.
      if (!apply((x) => patchItem(x, clip.id, { colorGrade: grade ?? undefined })))
        throw new Error("The match wasn't applied: the clip was removed or its track is locked.");
    }
    return matchSummary(
      nameOf(s, clip),
      refItem ? nameOf(s, refItem) : "the image",
      changed,
      hasLook(clip) || hasLook(refItem),
    );
  };

  return (
    <ColourMatch
      options={options}
      onMatch={onMatch}
      disabledReason={
        files.has(assetOf(sequence, clip).id) ? null : "Relink this clip's media to match colour."
      }
    />
  );
}
