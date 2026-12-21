import { useId, useSyncExternalStore } from "react";
import {
  MAX_FADER,
  MIN_FADER,
  type Sequence,
  type Track,
  type TrackId,
  assetOf,
  setTrackMix,
  trackHeard,
} from "@/lib/sequence/model";
import { MAX_OUTPUT_GAIN } from "@/lib/sequence/loudness";
import { currentLevels, maxPeak, meterAt, onLevels } from "@/lib/sequence/mixlevels";

const FLOOR = -60;
const dbText = (v: number) => (v <= MIN_FADER ? "−∞ dB" : `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`);
const panText = (p: number) =>
  Math.abs(p) < 0.005 ? "Centre" : `${p < 0 ? "L" : "R"} ${Math.round(Math.abs(p) * 100)}`;
const peakText = (v: number) => (Number.isFinite(v) ? `${v > 0 ? "+" : ""}${v.toFixed(1)}` : "−∞");

/** A stereo peak meter, −60…0 dBFS (red past 0). */
function Meter({ label, value }: { label: string; value: [number, number] | null }) {
  const bar = (v: number | undefined) =>
    v === undefined || !Number.isFinite(v) ? 0 : Math.min(1, Math.max(0, (v - FLOOR) / -FLOOR));
  const text = value
    ? `Left ${peakText(value[0])}, right ${peakText(value[1])} dBFS`
    : "No reading — press Play";
  return (
    <div className="seq-mix-meter" role="img" aria-label={`${label} meter: ${text}`} title={text}>
      {[0, 1].map((ch) => (
        <span key={ch} className={value && value[ch]! >= 0 ? "over" : ""}>
          <i style={{ height: `${bar(value?.[ch]) * 100}%` }} />
        </span>
      ))}
    </div>
  );
}

/** A vertical fader in dB; double-click returns it to 0 dB. */
function Fader({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <input
      className="seq-fader"
      type="range"
      aria-label={label}
      aria-valuetext={dbText(value)}
      min={min}
      max={max}
      step={0.5}
      value={value}
      title="Double-click for 0 dB"
      onChange={(e) => onChange(Number(e.target.value))}
      onDoubleClick={() => onChange(0)}
    />
  );
}

/**
 * The track mixer: a fader, balance, mute and solo for each track's sound, and the output gain,
 * with peak meters at the playhead for the mix that last played.
 */
export function MixerPanel({
  sequence,
  frame,
  commit,
  onClose,
}: {
  sequence: Sequence;
  frame: number;
  commit: (fn: (s: Sequence) => Sequence, key?: string) => boolean;
  onClose: () => void;
}) {
  const uid = useId();
  const published = useSyncExternalStore(onLevels, currentLevels, () => null);
  const levels = published?.sequence === sequence ? published.levels : null;
  const seconds = frame / sequence.fps;
  const order: TrackId[] = ["V1", "V2", "V3", "A1", "A2", "A3"];
  const soloing = sequence.tracks.some((t) => t.solo);
  const hasSound = (t: TrackId) =>
    sequence.items.some((c) => c.track === t && !c.title && assetOf(sequence, c).hasAudio);
  const set = (t: TrackId, patch: Partial<Pick<Track, "gain" | "pan" | "solo">>, key?: string) =>
    commit((s) => setTrackMix(s, t, patch), key);
  const touched = sequence.tracks.some((t) => t.gain || t.pan || t.solo);
  const output = sequence.outputGain ?? 0;
  const outputPeak = levels ? maxPeak(levels, "output") : -Infinity;

  return (
    <section className="seq-autocap seq-mixer" aria-labelledby={`${uid}-h`}>
      <header>
        <h2 id={`${uid}-h`}>Mixer</h2>
        {soloing && <span className="seq-badge">Solo on</span>}
        <button type="button" aria-label="Close mixer" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="seq-mix-strips">
        {order.map((id) => {
          const t = sequence.tracks.find((x) => x.id === id)!,
            gain = t.gain ?? 0,
            pan = t.pan ?? 0,
            sound = hasSound(id),
            heard = trackHeard(sequence, id);
          const peak = levels && levels.tracks.has(id) ? maxPeak(levels, id) : null;
          return (
            <div
              key={id}
              role="group"
              aria-label={`${id} channel`}
              className={`seq-mix-strip ${sound ? "" : "empty"} ${heard ? "" : "silent"}`}
            >
              <strong title={id.startsWith("V") ? "The sound of video clips on this track" : ""}>
                {id}
              </strong>
              <span className="seq-mix-value">{dbText(gain)}</span>
              <div className="seq-mix-fader-row">
                <Meter
                  label={id}
                  value={levels ? (meterAt(levels, id, seconds) ?? [-Infinity, -Infinity]) : null}
                />
                <Fader
                  label={`${id} volume`}
                  value={gain}
                  min={MIN_FADER}
                  max={MAX_FADER}
                  onChange={(v) => set(id, { gain: v }, `fader-${id}`)}
                />
              </div>
              <span className={`seq-mix-peak ${peak !== null && peak >= 0 ? "over" : ""}`}>
                {peak === null ? "Peak —" : `Peak ${peakText(peak)}`}
              </span>
              <input
                className="seq-pan"
                type="range"
                aria-label={`${id} balance`}
                aria-valuetext={panText(pan)}
                min={-100}
                max={100}
                step={1}
                value={Math.round(pan * 100)}
                title="Double-click to centre"
                onChange={(e) => set(id, { pan: Number(e.target.value) / 100 }, `pan-${id}`)}
                onDoubleClick={() => set(id, { pan: 0 })}
              />
              <span className="seq-mix-value">{panText(pan)}</span>
              <div className="seq-mix-buttons">
                <button
                  type="button"
                  aria-label={`Mute ${id} (mixer)`}
                  aria-pressed={t.muted}
                  className="mute"
                  onClick={() =>
                    commit((s) => ({
                      ...s,
                      tracks: s.tracks.map((x) => (x.id === id ? { ...x, muted: !x.muted } : x)),
                    }))
                  }
                >
                  M
                </button>
                <button
                  type="button"
                  aria-label={`Solo ${id}`}
                  aria-pressed={!!t.solo}
                  className="solo"
                  onClick={() => set(id, { solo: !t.solo })}
                >
                  S
                </button>
              </div>
            </div>
          );
        })}
        <div role="group" aria-label="Output channel" className="seq-mix-strip output">
          <strong>Output</strong>
          <span className="seq-mix-value">{dbText(output)}</span>
          <div className="seq-mix-fader-row">
            <Meter
              label="Output"
              value={levels ? (meterAt(levels, "output", seconds) ?? [-Infinity, -Infinity]) : null}
            />
            <Fader
              label="Output gain"
              value={output}
              min={-MAX_OUTPUT_GAIN}
              max={MAX_OUTPUT_GAIN}
              onChange={(v) =>
                commit((s) => ({ ...s, outputGain: v || undefined }), "fader-output")
              }
            />
          </div>
          <span className={`seq-mix-peak ${outputPeak >= 0 ? "over" : ""}`}>
            {levels ? `Peak ${peakText(outputPeak)}` : "Peak —"}
          </span>
        </div>
      </div>
      {levels && outputPeak >= 0 && (
        <p className="seq-error" role="alert">
          The output goes over 0 dBFS (peak {peakText(outputPeak)}) and will clip. Pull a fader or
          the output gain down.
        </p>
      )}
      <div className="seq-actions">
        <button
          type="button"
          disabled={!touched}
          onClick={() =>
            commit((s) =>
              order.reduce((acc, id) => setTrackMix(acc, id, { gain: 0, pan: 0, solo: false }), s),
            )
          }
        >
          Reset faders, balance & solo
        </button>
        <span className="seq-subtle">
          {levels
            ? "Meters show peaks at the playhead for the mix that last played."
            : "Press Play to see meters. Faders, balance, mute and solo apply to the preview, Loudness and exports."}{" "}
          V1–V3 are the sound of video clips on those tracks.
        </span>
      </div>
    </section>
  );
}
