import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  LANGUAGES,
  MODELS,
  cancelAutoCaptions,
  isBusy,
  resetAutoCaptions,
  useAutoCaptions,
  type ModelKey,
} from "@/lib/reelforge/autocaptions";
import type { Files } from "@/lib/sequence/media";
import { type Item, type Sequence, type TrackId, assetOf } from "@/lib/sequence/model";
import {
  CUT_LABELS,
  DEFAULT_CUT_OPTIONS,
  type Cut,
  type CutKind,
  type CutOptions,
  applyCuts,
  companionTracks,
  findCuts,
  removedSeconds,
} from "@/lib/sequence/smartcut";
import { type Analysis, analyseClip, cannotAnalyse, stillValid } from "@/lib/sequence/smartcut-run";

const KINDS: CutKind[] = ["silence", "filler", "repeat", "retake"];
const cutKey = (c: Cut) => `${c.kind}:${c.start.toFixed(3)}`;
export const clock = (sec: number) => {
  const m = Math.floor(sec / 60),
    s = sec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
};

function usePref<T extends string>(key: string, initial: T, allowed: readonly string[]) {
  const [v, setV] = useState<T>(initial);
  useEffect(() => {
    try {
      const s = localStorage.getItem(`reelcraft.smartcut.${key}`);
      if (s !== null && allowed.includes(s)) setV(s as T);
    } catch {
      /* storage unavailable */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const update = (next: T) => {
    setV(next);
    try {
      localStorage.setItem(`reelcraft.smartcut.${key}`, next);
    } catch {
      /* storage unavailable */
    }
  };
  return [v, update] as const;
}

/**
 * Smart cut: transcribe the selected clip on this device, propose cuts for dead air, filler
 * words, stutters and retakes, let the person review them, and apply them as one undo step.
 */
export function SmartCutPanel({
  sequence,
  files,
  clip,
  apply,
  onSeek,
  onPreview,
  onClose,
}: {
  sequence: Sequence;
  files: Files;
  clip: Item | undefined;
  apply: (edit: (s: Sequence) => Sequence) => boolean;
  onSeek: (frame: number) => void;
  /** Proposed cut ranges (timeline frames) to show on the timeline, or null. */
  onPreview: (p: { itemId: string; ranges: [number, number][] } | null) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const job = useAutoCaptions("smartcut");
  const busy = isBusy(job);
  const [model, setModel] = usePref<ModelKey>("model", "accurate", Object.keys(MODELS));
  const [language, setLanguage] = usePref<string>(
    "language",
    "",
    LANGUAGES.map(([c]) => c),
  );
  const [opts, setOpts] = useState<CutOptions>(DEFAULT_CUT_OPTIONS);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const companions = useMemo(() => (clip ? companionTracks(sequence, clip) : []), [sequence, clip]);
  const [along, setAlong] = useState<TrackId[]>([]);
  // Default: cut the tracks that look recorded together with this clip.
  useEffect(() => {
    setAlong(companions.filter((c) => c.synced).map((c) => c.track));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip?.id]);

  const problem = cannotAnalyse(sequence, clip, files);
  const valid = stillValid(analysis, clip);
  const cuts = useMemo(
    () => (valid ? findCuts(analysis!.words, analysis!.duration, opts, analysis!.env) : []),
    [valid, analysis, opts],
  );
  const chosen = cuts.filter((c) => !off.has(cutKey(c)));
  const removed = removedSeconds(chosen);
  const fps = sequence.fps;

  // Show the chosen cuts on the timeline while reviewing.
  useEffect(() => {
    onPreview(
      valid && clip && chosen.length
        ? {
            itemId: clip.id,
            ranges: chosen.map((c) => [
              Math.round(clip.start + c.start * fps),
              Math.round(clip.start + c.end * fps),
            ]),
          }
        : null,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valid, clip?.id, clip?.start, chosen.map(cutKey).join("|")]);
  useEffect(() => () => onPreview(null), [onPreview]);

  // Toast only for an analysis that finished while this panel was open.
  const prev = useRef(job.status);
  useEffect(() => {
    const was = prev.current;
    prev.current = job.status;
    if (was === job.status || !isBusy({ ...job, status: was })) return;
    if (job.status === "error" && job.error) toast.error(job.error);
  }, [job]);

  const run = () => {
    if (!clip) return;
    resetAutoCaptions();
    setOff(new Set());
    void analyseClip(sequence, clip, files, { model, language }, setAnalysis);
  };
  const applyNow = () => {
    if (!clip || !chosen.length) return;
    let result = { removedFrames: 0, pieces: 0 };
    const ok = apply((s) => {
      const r = applyCuts(s, clip.id, chosen, along);
      result = r;
      return r.sequence;
    });
    if (!ok) return;
    toast.success(
      `Cut ${chosen.length} ${chosen.length === 1 ? "place" : "places"} — ${clock(result.removedFrames / fps)} removed.`,
      { description: "Undo puts everything back." },
    );
    setAnalysis(null);
  };
  const setKind = (kind: CutKind, on: boolean) =>
    setOff((o) => {
      const next = new Set(o);
      for (const c of cuts.filter((x) => x.kind === kind)) {
        if (on) next.delete(cutKey(c));
        else next.add(cutKey(c));
      }
      return next;
    });
  const field = (label: string, control: ReactNode) => (
    <label className="seq-field">
      {label}
      {control}
    </label>
  );
  const slider = (label: string, k: "minPause" | "padding", min: number, max: number) => (
    <label className="seq-field seq-slider">
      <span>
        {label}
        <output>{opts[k].toFixed(2)} s</output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={0.05}
        value={opts[k]}
        onChange={(e) => setOpts((o) => ({ ...o, [k]: Number(e.target.value) }))}
      />
    </label>
  );

  return (
    <section className="seq-autocap seq-smartcut" aria-labelledby={`${uid}-h`}>
      <header>
        <h2 id={`${uid}-h`}>Smart cut</h2>
        <span className="seq-badge">On-device</span>
        <button type="button" aria-label="Close smart cut" onClick={onClose}>
          ✕
        </button>
      </header>
      <p className="seq-subtle">
        Listens to the selected clip and cuts pauses, filler words, stutters and retakes. Review
        every cut before applying; Undo puts everything back.
      </p>
      {problem ? (
        <p className="seq-error" role="alert">
          {problem}
        </p>
      ) : (
        <p className="seq-subtle">
          Clip: <strong>{assetOf(sequence, clip!).name}</strong> · {clock(clip!.frames / fps)}
        </p>
      )}
      <div className="seq-autocap-grid">
        {field(
          "Model",
          <select
            value={model}
            disabled={busy}
            onChange={(e) => setModel(e.target.value as ModelKey)}
          >
            {(Object.keys(MODELS) as ModelKey[]).map((k) => (
              <option key={k} value={k}>
                {MODELS[k].label} · {MODELS[k].size}
              </option>
            ))}
          </select>,
        )}
        {field(
          "Language",
          <select value={language} disabled={busy} onChange={(e) => setLanguage(e.target.value)}>
            {LANGUAGES.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>,
        )}
        {slider("Cut pauses longer than", "minPause", 0.3, 2)}
        {slider("Keep around speech", "padding", 0.05, 0.4)}
        <label className="seq-autocap-check">
          <input
            type="checkbox"
            checked={opts.fillers}
            onChange={(e) => setOpts((o) => ({ ...o, fillers: e.target.checked }))}
          />
          Filler words (um, uh)
        </label>
        <label className="seq-autocap-check">
          <input
            type="checkbox"
            checked={opts.retakes}
            onChange={(e) => setOpts((o) => ({ ...o, retakes: e.target.checked }))}
          />
          Stutters and retakes (keeps the last take)
        </label>
      </div>
      {companions.length > 0 && (
        <fieldset className="seq-smartcut-along">
          <legend>Also cut, to stay in sync</legend>
          {companions.map(({ track, synced }) => (
            <label key={track}>
              <input
                type="checkbox"
                checked={along.includes(track)}
                onChange={(e) =>
                  setAlong((a) => (e.target.checked ? [...a, track] : a.filter((t) => t !== track)))
                }
              />
              {track}
              {synced ? " · recorded with this clip" : ""}
            </label>
          ))}
        </fieldset>
      )}
      <div className="seq-actions">
        {busy ? (
          <button type="button" onClick={cancelAutoCaptions}>
            Cancel
          </button>
        ) : (
          <button
            type="button"
            className={valid ? "" : "seq-primary"}
            disabled={!!problem}
            onClick={run}
          >
            {valid ? "Analyse again" : "Find cuts"}
          </button>
        )}
        {valid && (
          <button
            type="button"
            className="seq-primary"
            disabled={!chosen.length || busy}
            onClick={applyNow}
          >
            Apply {chosen.length} cut{chosen.length === 1 ? "" : "s"}
          </button>
        )}
        {valid && (
          <span className="seq-subtle" aria-live="polite">
            Removes {clock(removed)} · {clock(analysis!.duration)} →{" "}
            {clock(analysis!.duration - removed)}
          </span>
        )}
      </div>
      {(busy || job.status === "error") && (
        <div className="seq-autocap-status" aria-live="polite">
          {busy && (
            <div
              className="seq-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(job.progress * 100)}
            >
              <i style={{ width: `${Math.round(job.progress * 100)}%` }} />
            </div>
          )}
          {job.status === "error" ? (
            <p role="alert" className="seq-error">
              {job.error}
            </p>
          ) : (
            <p className="seq-subtle">{job.detail}</p>
          )}
        </div>
      )}
      {valid && (
        <>
          <div className="seq-smartcut-kinds" role="group" aria-label="Cut types">
            {KINDS.map((k) => {
              const all = cuts.filter((c) => c.kind === k);
              if (!all.length) return null;
              const on = all.filter((c) => !off.has(cutKey(c))).length;
              return (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={on === all.length}
                    ref={(el) => {
                      if (el) el.indeterminate = on > 0 && on < all.length;
                    }}
                    onChange={(e) => setKind(k, e.target.checked)}
                  />
                  {CUT_LABELS[k]}s · {on}/{all.length}
                </label>
              );
            })}
          </div>
          {cuts.length ? (
            <ol className="seq-smartcut-list" aria-label="Proposed cuts">
              {cuts.map((c) => {
                const k = cutKey(c);
                return (
                  <li key={k} className={off.has(k) ? "kept" : ""}>
                    <input
                      type="checkbox"
                      aria-label={`Cut ${CUT_LABELS[c.kind].toLowerCase()} at ${clock(c.start)}`}
                      checked={!off.has(k)}
                      onChange={(e) =>
                        setOff((o) => {
                          const next = new Set(o);
                          if (e.target.checked) next.delete(k);
                          else next.add(k);
                          return next;
                        })
                      }
                    />
                    <span className={`seq-cutkind ${c.kind}`}>{CUT_LABELS[c.kind]}</span>
                    <button
                      type="button"
                      className="seq-cuttime"
                      title="Jump here (1 s before the cut)"
                      onClick={() =>
                        clip && onSeek(Math.max(0, Math.round(clip.start + (c.start - 1) * fps)))
                      }
                    >
                      {clock(c.start)}
                    </button>
                    <span className="seq-subtle">{(c.end - c.start).toFixed(1)} s</span>
                    <span className="seq-cuttext">{c.text}</span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="seq-subtle">Nothing to cut with these settings.</p>
          )}
        </>
      )}
    </section>
  );
}
