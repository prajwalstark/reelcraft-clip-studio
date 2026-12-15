import { fmtTC, type Clip } from "@/lib/reelforge/core";
import { outputDuration, sourceTime, videoFilter } from "@/lib/reelforge/editing";
import { matchFrames, matchSummary } from "@/lib/reelforge/grading/match";
import {
  sampleImage,
  sampleTimes,
  sampleVideo,
  SAMPLE_WIDTH,
} from "@/lib/reelforge/grading/sample";
import { getState, updateClip, useStore } from "@/lib/reelforge/store";
import { ColourMatch, type MatchReference } from "./ColourMatch";

const nameOf = (c: Clip, i: number) => `${c.title.trim() || `Clip ${i + 1}`}`;
const hasLook = (c: Clip | undefined) => !!c?.grade?.lookId && (c.grade.intensity ?? 0) > 0;

/** Frames across what the clip actually plays (cuts skipped), as the grader sees them. */
function framesOf(file: Blob, c: Clip, signal: AbortSignal) {
  const times = sampleTimes(0, outputDuration(c)).map((t) => sourceTime(c, t));
  // The basic adjustments are a CSS filter drawn before the grade; blur is scaled to the sample.
  return sampleVideo(file, times, signal, videoFilter(c, (SAMPLE_WIDTH * 9) / 16));
}

/** Colour match between the short's clips (all cut from the one source), or to a still. */
export function ShortsColourMatch({ clip }: { clip: Clip }) {
  const clips = useStore((s) => s.project.clips);
  const hasFile = useStore((s) => !!s.rt.file);
  const options = clips
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => c.id !== clip.id)
    .map(({ c, i }) => ({
      id: c.id,
      label: `${nameOf(c, i)} · ${fmtTC(c.start)}–${fmtTC(c.end)}`,
    }));

  const onMatch = async (ref: MatchReference, amount: number, signal: AbortSignal) => {
    const file = getState().rt.file;
    if (!file) throw new Error("Reload the source video to match colour.");
    const target = await framesOf(file, clip, signal);
    let refName = "the image";
    let reference: { frames: Uint8ClampedArray[]; grade?: Clip["colorGrade"] };
    let refClip: Clip | undefined;
    if (ref.kind === "image") reference = { frames: await sampleImage(ref.file, signal) };
    else {
      const all = getState().project.clips;
      refClip = all.find((c) => c.id === ref.id);
      if (!refClip) throw new Error("That clip no longer exists.");
      refName = nameOf(refClip, all.indexOf(refClip));
      // Measure the reference through its own basic adjustments and grade, as it looks.
      reference = { frames: await framesOf(file, refClip, signal), grade: refClip.colorGrade };
    }
    signal.throwIfAborted();
    const all = getState().project.clips;
    const now = all.find((c) => c.id === clip.id);
    if (!now) throw new Error("This clip was removed while matching.");
    const grade = matchFrames({ frames: target, grade: now.colorGrade }, reference, amount);
    updateClip(now.id, { colorGrade: grade ?? undefined });
    return matchSummary(
      nameOf(now, all.indexOf(now)),
      refName,
      JSON.stringify(grade ?? null) !== JSON.stringify(now.colorGrade ?? null),
      hasLook(now) || hasLook(refClip),
    );
  };

  return (
    <ColourMatch
      options={options}
      onMatch={onMatch}
      disabledReason={hasFile ? null : "Reload the source video to match colour."}
    />
  );
}
