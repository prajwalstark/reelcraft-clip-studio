// Runs the speech analysis for Smart cut: read the clip's own audio, transcribe it on this
// device (the shared Whisper engine) and measure its loudness. The result is kept by the panel
// so changing a setting re-plans the cuts instantly, without transcribing again.
import type { Word } from "@/lib/reelforge/autocaption-core";
import {
  decodeRange,
  failJob,
  isBusy,
  reportReading,
  runJob,
  transcribeSamples,
  type ModelKey,
} from "@/lib/reelforge/autocaptions";
import type { Files } from "./media";
import { type Item, type Sequence, assetOf } from "./model";
import { loudness } from "./smartcut";

export interface Analysis {
  /** Which clip, and which stretch of its source, this describes. */
  itemId: string;
  sourceIn: number;
  frames: number;
  words: Word[];
  env: Float32Array;
  /** Clip length in seconds. */
  duration: number;
}

/** Is this analysis still about the clip as it is now (not moved in its source or trimmed)? */
export const stillValid = (a: Analysis | null, c: Item | undefined): a is Analysis =>
  !!a &&
  !!c &&
  a.itemId === c.id &&
  Math.abs(a.sourceIn - c.sourceIn) < 1e-6 &&
  a.frames === c.frames;

/** Why a clip can't be analysed, or null when it can. */
export function cannotAnalyse(s: Sequence, c: Item | undefined, files: Files): string | null {
  if (!c) return "Select a clip with speech on the timeline.";
  if (c.title) return "Titles have no sound — select a clip with speech.";
  const a = assetOf(s, c);
  if (a.kind === "image" || !a.hasAudio) return "This clip has no sound to analyse.";
  if (!files.has(c.assetId)) return `Relink ${a.name} first.`;
  return null;
}

/** What a speech analysis heard in a stretch of a file (times from the stretch's start). */
export interface Heard {
  words: Word[];
  env: Float32Array;
  duration: number;
}

/**
 * Transcribe [start, end) of a file's audio on this device and measure its loudness; `done`
 * receives what was heard. Shared by Sequence Studio and the Shorts editor.
 */
export async function analyseRange(
  file: File,
  start: number,
  end: number,
  opts: { model: ModelKey; language: string },
  done: (h: Heard) => void,
) {
  if (isBusy()) return;
  const duration = end - start;
  if (!(duration >= 0.5)) return failJob("smartcut", "Choose at least half a second to analyse.");
  await runJob("smartcut", async (signal) => {
    reportReading(0);
    const samples = await decodeRange(file, start, end, signal, reportReading);
    const words = await transcribeSamples(samples, 0, opts, signal);
    done({ words, env: loudness(samples), duration });
    return {
      added: words.length,
      detail: words.length ? `Heard ${words.length} words.` : "No speech was heard here.",
    };
  });
}

/** Transcribe the clip's speech and measure it; `done` receives the analysis. */
export async function analyseClip(
  s: Sequence,
  c: Item,
  files: Files,
  opts: { model: ModelKey; language: string },
  done: (a: Analysis) => void,
) {
  if (isBusy()) return;
  const problem = cannotAnalyse(s, c, files);
  if (problem) return failJob("smartcut", problem);
  const file = files.get(c.assetId)!;
  const duration = c.frames / s.fps;
  await analyseRange(file, c.sourceIn, c.sourceIn + duration, opts, (h) =>
    done({ itemId: c.id, sourceIn: c.sourceIn, frames: c.frames, ...h }),
  );
}
