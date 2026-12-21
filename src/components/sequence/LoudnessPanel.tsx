import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { MediaSession, RATE, mixSignature, type Files } from "@/lib/sequence/media";
import { type Sequence, totalFrames } from "@/lib/sequence/model";
import {
  LOUDNESS_TARGETS,
  type Loudness,
  MAX_OUTPUT_GAIN,
  measureInWorker,
  normalizeGain,
} from "@/lib/sequence/loudness";
import { timecode } from "@/lib/sequence/notes";

/** The last measurement, kept while the panel is closed (until the mix changes). */
let kept: { signature: string; result: Loudness } | null = null;

const fmt = (v: number, unit: string, signed = false) =>
  Number.isFinite(v) ? `${signed && v > 0 ? "+" : ""}${v.toFixed(1)} ${unit}` : "—";

type Target = { id: string; lufs: number; ceiling: number };
const DEFAULT_TARGET: Target = { ...LOUDNESS_TARGETS[0] };

/**
 * Measure the sequence's mix (BS.1770 / EBU R128) and set the output gain that brings it to a
 * delivery target without exceeding a true-peak ceiling.
 */
export function LoudnessPanel({
  sequence,
  files,
  frame,
  setGain,
  onSeek,
  onClose,
}: {
  sequence: Sequence;
  files: Files;
  frame: number;
  /** Commit a new output gain (dB); `key` merges typing into one undo step. */
  setGain: (gain: number, key?: string) => void;
  onSeek: (frame: number) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const signature = mixSignature(sequence);
  const [result, setResult] = useState(kept);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<Target>(DEFAULT_TARGET);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const gain = sequence.outputGain ?? 0;
  const stale = !!result && result.signature !== signature;
  const m = result?.result;
  const total = totalFrames(sequence);

  const analyze = async () => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setError("");
    setProgress(0);
    const session = new MediaSession(sequence, files, c.signal);
    try {
      const mix = await session.mix((p) => setProgress(p * 0.8));
      session.dispose();
      if (!mix) {
        setResult(null);
        kept = null;
        setError("Nothing in the sequence is audible.");
        return;
      }
      setProgress(0.85);
      const measured = await measureInWorker(mix, RATE, c.signal);
      kept = { signature, result: measured };
      setResult(kept);
    } catch (e) {
      if (!c.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      session.dispose();
      if (controller.current === c) {
        controller.current = null;
        setProgress(null);
      }
    }
  };

  const normalize = () => {
    if (!m) return;
    const n = normalizeGain(m, target.lufs, target.ceiling);
    if (!n) return;
    setGain(n.gain);
    const after = `${fmt(m.integrated + n.gain, "LUFS")}, true peak ${fmt(m.truePeak + n.gain, "dBTP")}`;
    if (n.limit === "peak")
      toast.warning(
        `Output gain ${fmt(n.gain, "dB", true)}: ${after}. The true-peak ceiling stopped it short of ${target.lufs} LUFS — lower the loudest moments to get closer.`,
      );
    else if (n.limit === "range")
      toast.warning(`Output gain limited to ${fmt(n.gain, "dB", true)}: ${after}.`);
    else toast.success(`Output gain ${fmt(n.gain, "dB", true)}: ${after}.`);
  };

  const integrated = m ? m.integrated + gain : NaN,
    peak = m ? m.truePeak + gain : NaN,
    off = integrated - target.lufs;
  const loudest = m && m.shortTerm.length ? m.shortTerm.indexOf(Math.max(...m.shortTerm)) : -1;
  const atFrame = (step: number) =>
    Math.min(Math.max(0, total - 1), Math.round((step + 1) * m!.step * sequence.fps));

  return (
    <section className="seq-autocap seq-loudness" aria-labelledby={`${uid}-h`}>
      <header>
        <h2 id={`${uid}-h`}>Loudness</h2>
        {m && !stale && Number.isFinite(integrated) && (
          <span className="seq-badge">
            {Math.abs(off) <= 0.5
              ? "On target"
              : `${Math.abs(off).toFixed(1)} LU ${off < 0 ? "below" : "above"} target`}
          </span>
        )}
        <button type="button" aria-label="Close loudness" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="seq-actions">
        <button
          type="button"
          className="seq-primary"
          disabled={progress !== null || !sequence.items.length}
          onClick={() => void analyze()}
        >
          {m ? "Measure again" : "Measure mix"}
        </button>
        {progress !== null && (
          <button type="button" onClick={() => controller.current?.abort()}>
            Cancel
          </button>
        )}
        <label className="seq-loud-field">
          Target
          <select
            aria-label="Loudness target"
            value={target.id}
            onChange={(e) => {
              const preset = LOUDNESS_TARGETS.find((t) => t.id === e.target.value);
              setTarget(preset ? { ...preset } : { ...target, id: "custom" });
            }}
          >
            {LOUDNESS_TARGETS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label} · {t.lufs} LUFS
              </option>
            ))}
            <option value="custom">Custom</option>
          </select>
        </label>
        {target.id === "custom" && (
          <>
            <label className="seq-loud-field">
              LUFS
              <DraftNumber
                label="Target loudness (LUFS)"
                min={-40}
                max={-5}
                step={0.5}
                value={target.lufs}
                onChange={(lufs) => setTarget({ ...target, lufs })}
              />
            </label>
            <label className="seq-loud-field">
              Ceiling dBTP
              <DraftNumber
                label="True-peak ceiling (dBTP)"
                min={-9}
                max={0}
                step={0.5}
                value={target.ceiling}
                onChange={(ceiling) => setTarget({ ...target, ceiling })}
              />
            </label>
          </>
        )}
        <button
          type="button"
          disabled={!m || stale || !Number.isFinite(m.integrated) || progress !== null}
          title={`Set the output gain to reach ${target.lufs} LUFS, peaks at most ${target.ceiling} dBTP`}
          onClick={normalize}
        >
          Normalize to {target.lufs} LUFS
        </button>
        <label className="seq-loud-field">
          Output gain dB
          <DraftNumber
            label="Output gain (dB)"
            min={-MAX_OUTPUT_GAIN}
            max={MAX_OUTPUT_GAIN}
            step={0.1}
            value={gain}
            onChange={(v) => setGain(Math.round(v * 10) / 10)}
          />
        </label>
      </div>
      {progress !== null && (
        <div
          className="seq-progress"
          role="progressbar"
          aria-label="Measuring loudness"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <i style={{ width: `${progress * 100}%` }} />
        </div>
      )}
      {error && (
        <p className="seq-error" role="alert">
          {error}
        </p>
      )}
      {m ? (
        <>
          {stale && (
            <p className="seq-subtle" role="status">
              The mix has changed since this measurement. Measure again before normalizing.
            </p>
          )}
          <dl className="seq-loud-stats" aria-label="Loudness measurement">
            <div>
              <dt>Integrated</dt>
              <dd>{fmt(integrated, "LUFS")}</dd>
            </div>
            <div>
              <dt>True peak</dt>
              <dd className={peak > target.ceiling ? "over" : ""}>{fmt(peak, "dBTP")}</dd>
            </div>
            <div>
              <dt>Loudness range</dt>
              <dd>{fmt(m.range, "LU")}</dd>
            </div>
            <div>
              <dt>Max short-term</dt>
              <dd>{fmt(m.maxShortTerm + gain, "LUFS")}</dd>
            </div>
            <div>
              <dt>Max momentary</dt>
              <dd>{fmt(m.maxMomentary + gain, "LUFS")}</dd>
            </div>
          </dl>
          {peak > 0 && (
            <p className="seq-error" role="alert">
              Peaks reach {fmt(peak, "dBTP", true)}: the mix will clip. Normalize, or lower the
              output gain.
            </p>
          )}
          <LoudnessGraph
            result={m}
            gain={gain}
            target={target.lufs}
            playhead={total ? frame / sequence.fps : 0}
            duration={total / sequence.fps}
            onSeek={(seconds) =>
              onSeek(Math.min(Math.max(0, total - 1), Math.round(seconds * sequence.fps)))
            }
          />
          <div className="seq-actions">
            <button
              type="button"
              disabled={loudest < 0 || stale}
              onClick={() => onSeek(atFrame(loudest))}
            >
              Jump to loudest moment
              {loudest >= 0 && !stale ? ` (${timecode(atFrame(loudest), sequence.fps)})` : ""}
            </button>
            <span className="seq-subtle">
              Short-term (green) and momentary (blue) loudness from −60 to 0 LUFS; the dashed line
              is the target. Measured to ITU-R BS.1770-4 / EBU R128 on the whole mix
              {gain ? `, shown with the ${fmt(gain, "dB", true)} output gain` : ""}.
            </span>
          </div>
        </>
      ) : (
        progress === null &&
        !error && (
          <p className="seq-subtle">
            Measure the mix to see its integrated loudness, true peak and loudness range, then
            normalize it for where it's going. The output gain applies to the preview and exports.
          </p>
        )
      )}
    </section>
  );
}

/** A number field that commits a valid, in-range value on Enter or blur (so typing "-" is fine). */
function DraftNumber({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <input
      type="number"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const v = Number(draft);
        if (draft.trim() && Number.isFinite(v) && v >= min && v <= max) onChange(v);
        else setDraft(String(value));
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );
}

const FLOOR = -60;

/** Short-term loudness across the sequence (momentary behind it), with the target line. */
function LoudnessGraph({
  result,
  gain,
  target,
  playhead,
  duration,
  onSeek,
}: {
  result: Loudness;
  gain: number;
  target: number;
  playhead: number;
  duration: number;
  onSeek: (seconds: number) => void;
}) {
  const W = 1000,
    H = 120;
  const y = (v: number) => (Math.min(0, Math.max(FLOOR, v + gain)) / FLOOR) * H;
  const path = (values: Float32Array) => {
    if (!values.length || duration <= 0) return "";
    let d = "";
    for (let i = 0; i < values.length; i++) {
      const x = (((i + 1) * result.step) / duration) * W;
      d += `${i ? "L" : "M"}${Math.min(W, x).toFixed(1)},${y(values[i]!).toFixed(1)}`;
    }
    return d;
  };
  return (
    <svg
      className="seq-loud-graph"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Short-term loudness over the sequence, ${FLOOR} to 0 LUFS, target ${target} LUFS. Click to move the playhead.`}
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        if (box.width > 0) onSeek(((e.clientX - box.left) / box.width) * duration);
      }}
    >
      {[-12, -24, -36, -48].map((v) => (
        <line key={v} className="grid" x1={0} x2={W} y1={(v / FLOOR) * H} y2={(v / FLOOR) * H} />
      ))}
      <path className="momentary" d={path(result.momentary)} />
      <path className="short" d={path(result.shortTerm)} />
      <line className="target" x1={0} x2={W} y1={(target / FLOOR) * H} y2={(target / FLOOR) * H} />
      {duration > 0 && (
        <line
          className="playhead"
          x1={(playhead / duration) * W}
          x2={(playhead / duration) * W}
          y1={0}
          y2={H}
        />
      )}
    </svg>
  );
}
