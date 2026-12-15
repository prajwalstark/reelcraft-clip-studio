import { useEffect, useMemo, useRef, useState } from "react";
import { Scissors } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { fmtTC, type Clip } from "@/lib/reelforge/core";
import {
  LANGUAGES,
  MODELS,
  cancelAutoCaptions,
  isBusy,
  resetAutoCaptions,
  useAutoCaptions,
  type ModelKey,
} from "@/lib/reelforge/autocaptions";
import { cutsOf, outputDuration } from "@/lib/reelforge/editing";
import { getState, seek, updateClip, useStore } from "@/lib/reelforge/store";
import {
  CUT_LABELS,
  DEFAULT_CUT_OPTIONS,
  type Cut,
  type CutOptions,
  findCuts,
  removedSeconds,
} from "@/lib/sequence/smartcut";
import { type Heard, analyseRange } from "@/lib/sequence/smartcut-run";

const field = "w-full rounded border bg-background p-2 text-xs";
const keyOf = (c: Cut) => `${c.kind}:${c.start.toFixed(3)}`;
const CHIP: Record<Cut["kind"], string> = {
  silence: "bg-red-400/80",
  filler: "bg-amber-300",
  repeat: "bg-violet-300",
  retake: "bg-sky-300",
};

/**
 * Smart cut for a short: listen to the clip on this device and remove pauses, filler words,
 * stutters and retakes from inside it. The clip's source trim is untouched; removed stretches
 * are skipped by the preview and both exporters, and Restore brings them back.
 */
export function SmartCut({ clip }: { clip: Clip }) {
  const job = useAutoCaptions("smartcut");
  const busy = isBusy(job);
  const hasFile = useStore((s) => !!s.rt.file);
  const [model, setModel] = useState<ModelKey>("accurate");
  const [language, setLanguage] = useState("");
  const [opts, setOpts] = useState<CutOptions>(DEFAULT_CUT_OPTIONS);
  // What was heard, for this clip's exact stretch of the source.
  const [heard, setHeard] = useState<(Heard & { id: string; start: number; end: number }) | null>(
    null,
  );
  const [off, setOff] = useState<Set<string>>(new Set());
  const valid =
    !!heard && heard.id === clip.id && heard.start === clip.start && heard.end === clip.end;
  const cuts = useMemo(
    () => (valid ? findCuts(heard!.words, heard!.duration, opts, heard!.env) : []),
    [valid, heard, opts],
  );
  const chosen = cuts.filter((c) => !off.has(keyOf(c)));
  const applied = cutsOf(clip);
  const length = clip.end - clip.start;
  const removed = removedSeconds(chosen);

  // Toast only for an analysis that finished while this panel was open.
  const prev = useRef(job.status);
  useEffect(() => {
    const was = prev.current;
    prev.current = job.status;
    if (was === job.status || !isBusy({ ...job, status: was })) return;
    if (job.status === "error" && job.error) toast.error(job.error);
  }, [job]);

  const run = () => {
    const file = getState().rt.file;
    if (!file) {
      toast.error("Relink the source video first.");
      return;
    }
    resetAutoCaptions();
    setOff(new Set());
    const target = { id: clip.id, start: clip.start, end: clip.end };
    void analyseRange(file, clip.start, clip.end, { model, language }, (h) =>
      setHeard({ ...h, ...target }),
    );
  };
  const apply = () => {
    // Cuts are relative to the clip's start; the clip stores them in source seconds.
    updateClip(clip.id, {
      cuts: chosen.map((c) => [clip.start + c.start, clip.start + c.end] as [number, number]),
    });
    toast.success(
      `Cut ${chosen.length} place${chosen.length === 1 ? "" : "s"} — ${removed.toFixed(1)} s removed.`,
      {
        description: "Undo, or Restore all, brings them back.",
      },
    );
    setHeard(null);
  };

  return (
    <section
      aria-labelledby="smartcut-title"
      className="space-y-3 rounded-lg border border-primary/25 bg-primary/[0.04] p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id="smartcut-title" className="flex items-center gap-1.5 text-xs font-semibold">
          <Scissors className="h-3.5 w-3.5 text-primary" />
          Smart cut
        </h3>
        <span className="rounded-full border border-primary/30 px-2 py-0.5 text-[10px] text-primary">
          On-device
        </span>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Listens to this clip and removes pauses, filler words, stutters and retakes from inside it.
        Review every cut first; the clip's in and out points don't change.
      </p>

      {applied.length > 0 && (
        <div className="flex items-center justify-between gap-2 rounded border border-red-400/40 bg-red-400/[0.06] p-2 text-[11px]">
          <span>
            {applied.length} stretch{applied.length === 1 ? "" : "es"} removed · {length.toFixed(1)}{" "}
            s → {outputDuration({ ...clip, speed: 1 }).toFixed(1)} s
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2"
            onClick={() => updateClip(clip.id, { cuts: undefined })}
          >
            Restore all
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <label className="block text-xs">
          Model
          <select
            aria-label="Smart cut model"
            className={field}
            value={model}
            disabled={busy}
            onChange={(e) => setModel(e.target.value as ModelKey)}
          >
            {(Object.keys(MODELS) as ModelKey[]).map((k) => (
              <option key={k} value={k}>
                {MODELS[k].label} · {MODELS[k].size}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs">
          Language
          <select
            aria-label="Smart cut language"
            className={field}
            value={language}
            disabled={busy}
            onChange={(e) => setLanguage(e.target.value)}
          >
            {LANGUAGES.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs">
          <span className="flex justify-between">
            Cut pauses over{" "}
            <span className="tc text-muted-foreground">{opts.minPause.toFixed(2)} s</span>
          </span>
          <input
            aria-label="Cut pauses longer than (seconds)"
            type="range"
            min={0.3}
            max={2}
            step={0.05}
            value={opts.minPause}
            onChange={(e) => setOpts((o) => ({ ...o, minPause: Number(e.target.value) }))}
            className="w-full accent-[var(--color-primary)]"
          />
        </label>
        <label className="block text-xs">
          <span className="flex justify-between">
            Keep around speech{" "}
            <span className="tc text-muted-foreground">{opts.padding.toFixed(2)} s</span>
          </span>
          <input
            aria-label="Keep around speech (seconds)"
            type="range"
            min={0.05}
            max={0.4}
            step={0.05}
            value={opts.padding}
            onChange={(e) => setOpts((o) => ({ ...o, padding: Number(e.target.value) }))}
            className="w-full accent-[var(--color-primary)]"
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={opts.fillers}
            onChange={(e) => setOpts((o) => ({ ...o, fillers: e.target.checked }))}
          />
          Filler words
        </label>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={opts.retakes}
            onChange={(e) => setOpts((o) => ({ ...o, retakes: e.target.checked }))}
          />
          Stutters and retakes
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {busy ? (
          <Button size="sm" variant="secondary" onClick={cancelAutoCaptions}>
            Cancel
          </Button>
        ) : (
          <Button
            size="sm"
            variant={valid ? "secondary" : "default"}
            disabled={!hasFile}
            onClick={run}
          >
            {valid ? "Analyse again" : "Find cuts"}
          </Button>
        )}
        {valid && (
          <Button size="sm" disabled={!chosen.length || busy} onClick={apply}>
            Apply {chosen.length} cut{chosen.length === 1 ? "" : "s"}
          </Button>
        )}
        {valid && (
          <span className="tc text-[11px] text-muted-foreground" aria-live="polite">
            Removes {removed.toFixed(1)} s · {length.toFixed(1)} s → {(length - removed).toFixed(1)}{" "}
            s
          </span>
        )}
      </div>

      {(busy || job.status === "error") && (
        <div className="space-y-1" aria-live="polite">
          {busy && (
            <div
              className="h-1.5 overflow-hidden rounded bg-muted"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(job.progress * 100)}
            >
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${Math.round(job.progress * 100)}%` }}
              />
            </div>
          )}
          {job.status === "error" ? (
            <p role="alert" className="text-[11px] text-destructive">
              {job.error}
            </p>
          ) : (
            <p className="text-[11px] text-muted-foreground">{job.detail}</p>
          )}
        </div>
      )}

      {valid &&
        (cuts.length ? (
          <ol
            aria-label="Proposed cuts"
            className="max-h-56 space-y-1 overflow-auto rounded border p-1"
          >
            {cuts.map((c) => {
              const k = keyOf(c);
              return (
                <li
                  key={k}
                  className={`grid grid-cols-[auto_auto_auto_auto_1fr] items-center gap-2 rounded px-1.5 py-1 text-[11px] ${off.has(k) ? "opacity-50" : ""}`}
                >
                  <input
                    type="checkbox"
                    aria-label={`Cut ${CUT_LABELS[c.kind].toLowerCase()} at ${fmtTC(c.start)}`}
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
                  <span className={`rounded-full px-1.5 text-[10px] text-black ${CHIP[c.kind]}`}>
                    {CUT_LABELS[c.kind]}
                  </span>
                  <button
                    type="button"
                    className="tc rounded border px-1.5 hover:bg-accent"
                    title="Jump here (1 s before)"
                    onClick={() => seek(Math.max(clip.start, clip.start + c.start - 1))}
                  >
                    {fmtTC(c.start)}
                  </button>
                  <span className="tc text-muted-foreground">{(c.end - c.start).toFixed(1)} s</span>
                  <span className="truncate">{c.text}</span>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="text-[11px] text-muted-foreground">Nothing to cut with these settings.</p>
        ))}
    </section>
  );
}
