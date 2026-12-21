import { type Item, type Sequence, patchItem } from "@/lib/sequence/model";
import {
  AUDIO_PRESETS,
  type AudioEq,
  type AudioFx,
  type Compressor,
  DEFAULT_COMP,
  DEFAULT_EQ,
  DEFAULT_GATE,
  type Gate,
  compressionDb,
  eqStages,
  fxActive,
  responseDb,
} from "@/lib/sequence/audiofx";

const RATE = 48000;
const hz = (v: number) =>
  v >= 1000 ? `${+(v / 1000).toFixed(v >= 10000 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`;
const db = (v: number) => `${v > 0 ? "+" : ""}${+v.toFixed(1)} dB`;
const ms = (v: number) => `${+v.toFixed(v < 10 ? 1 : 0)} ms`;

function Slider({
  label,
  name = label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string;
  /** Accessible name, when the visible label relies on its group (e.g. "Attack" in the gate). */
  name?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="seq-field seq-slider">
      <span>
        {label}
        <output>{format(value)}</output>
      </span>
      <input
        type="range"
        aria-label={name}
        aria-valuetext={format(value)}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

/** Log-scaled position (0…1000) for a frequency between lo and hi. */
const toPos = (f: number, lo: number, hi: number) =>
  Math.round((Math.log(f / lo) / Math.log(hi / lo)) * 1000);
const fromPos = (p: number, lo: number, hi: number) => lo * (hi / lo) ** (p / 1000);

/** The EQ's frequency response, 20 Hz–20 kHz, ±18 dB. */
function EqCurve({ eq }: { eq: AudioEq }) {
  const stages = eqStages(eq, RATE),
    W = 300,
    H = 80;
  let d = "";
  for (let i = 0; i <= 120; i++) {
    const f = 20 * 1000 ** (i / 120),
      v = Math.max(-18, Math.min(18, responseDb(stages, f, RATE)));
    d += `${i ? "L" : "M"}${((i / 120) * W).toFixed(1)},${(H / 2 - (v / 18) * (H / 2)).toFixed(1)}`;
  }
  const x = (f: number) => (Math.log(f / 20) / Math.log(1000)) * W;
  return (
    <svg
      className="seq-eq-curve"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="EQ frequency response, 20 Hz to 20 kHz"
    >
      {[100, 1000, 10000].map((f) => (
        <line key={f} className="grid" x1={x(f)} x2={x(f)} y1={0} y2={H} />
      ))}
      <line className="grid" x1={0} x2={W} y1={H / 2} y2={H / 2} />
      <path d={d} />
    </svg>
  );
}

/** EQ, noise gate and compressor for a clip with sound. */
export function AudioFxControls({
  clip,
  commit,
}: {
  clip: Item;
  commit: (fn: (s: Sequence) => Sequence, key?: string) => boolean;
}) {
  const fx = clip.audioFx;
  const set = (next: AudioFx | undefined, key = `audiofx-${clip.id}`) =>
    commit((s) => patchItem(s, clip.id, { audioFx: next }), key);
  const update = (patch: Partial<AudioFx>) => {
    const next = { ...fx, ...patch };
    set(next.eq || next.gate || next.comp ? next : undefined);
  };
  const eq = fx?.eq,
    gate = fx?.gate,
    comp = fx?.comp;
  const setEq = (p: Partial<AudioEq>) => eq && update({ eq: { ...eq, ...p } });
  const setGate = (p: Partial<Gate>) => gate && update({ gate: { ...gate, ...p } });
  const setComp = (p: Partial<Compressor>) => comp && update({ comp: { ...comp, ...p } });

  return (
    <div className="seq-audiofx" role="group" aria-label="Audio effects">
      <span className="seq-transition-title">Audio effects</span>
      <div className="seq-audiofx-top">
        <label className="seq-field">
          Preset
          <select
            aria-label="Audio effects preset"
            value=""
            onChange={(e) => {
              const p = AUDIO_PRESETS.find((x) => x.id === e.target.value);
              if (p) set(structuredClone(p.fx), `audiofx-preset-${clip.id}`);
            }}
          >
            <option value="">Apply a preset…</option>
            {AUDIO_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {fx && (
          <button type="button" onClick={() => set(undefined, `audiofx-remove-${clip.id}`)}>
            Remove all
          </button>
        )}
      </div>
      <div className="seq-checks">
        <label>
          <input
            type="checkbox"
            checked={!!eq}
            onChange={(e) => update({ eq: e.target.checked ? { ...DEFAULT_EQ } : undefined })}
          />
          EQ
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!gate}
            onChange={(e) => update({ gate: e.target.checked ? { ...DEFAULT_GATE } : undefined })}
          />
          Noise gate
        </label>
        <label>
          <input
            type="checkbox"
            checked={!!comp}
            onChange={(e) => update({ comp: e.target.checked ? { ...DEFAULT_COMP } : undefined })}
          />
          Compressor
        </label>
        {fx && (
          <label title="Hear the clip without its effects, keeping the settings">
            <input
              type="checkbox"
              checked={!!fx.bypass}
              onChange={(e) => update({ bypass: e.target.checked || undefined })}
            />
            Bypass
          </label>
        )}
      </div>
      {eq && (
        <fieldset className="seq-audiofx-module" aria-label="EQ settings">
          <legend>EQ</legend>
          <EqCurve eq={eq} />
          <div className="seq-field-pair">
            <Slider
              label="Low cut"
              value={eq.lowCut}
              min={0}
              max={500}
              step={5}
              format={(v) => (v < 20 ? "Off" : hz(v))}
              onChange={(v) => setEq({ lowCut: v < 20 ? 0 : v })}
            />
            <Slider
              label="High cut"
              value={eq.highCut || 20000}
              min={1000}
              max={20000}
              step={100}
              format={(v) => (v >= 20000 ? "Off" : hz(v))}
              onChange={(v) => setEq({ highCut: v >= 20000 ? 0 : v })}
            />
          </div>
          <div className="seq-field-pair">
            <Slider
              label="Low (100 Hz)"
              value={eq.low}
              min={-18}
              max={18}
              step={0.5}
              format={db}
              onChange={(low) => setEq({ low })}
            />
            <Slider
              label="High (10 kHz)"
              value={eq.high}
              min={-18}
              max={18}
              step={0.5}
              format={db}
              onChange={(high) => setEq({ high })}
            />
          </div>
          <Slider
            label="Mid"
            value={eq.mid}
            min={-18}
            max={18}
            step={0.5}
            format={db}
            onChange={(mid) => setEq({ mid })}
          />
          <div className="seq-field-pair">
            <Slider
              label="Mid frequency"
              value={toPos(eq.midFreq, 100, 10000)}
              min={0}
              max={1000}
              step={1}
              format={(p) => hz(fromPos(p, 100, 10000))}
              onChange={(p) => setEq({ midFreq: Math.round(fromPos(p, 100, 10000)) })}
            />
            <Slider
              label="Mid width (Q)"
              value={eq.midQ}
              min={0.3}
              max={8}
              step={0.1}
              format={(v) => v.toFixed(1)}
              onChange={(midQ) => setEq({ midQ })}
            />
          </div>
        </fieldset>
      )}
      {gate && (
        <fieldset className="seq-audiofx-module" aria-label="Noise gate settings">
          <legend>Noise gate</legend>
          <div className="seq-field-pair">
            <Slider
              label="Threshold"
              name="Gate threshold"
              value={gate.threshold}
              min={-90}
              max={0}
              step={1}
              format={(v) => `${v} dBFS`}
              onChange={(threshold) => setGate({ threshold })}
            />
            <Slider
              label="Reduction"
              value={gate.reduction}
              min={-90}
              max={0}
              step={1}
              format={db}
              onChange={(reduction) => setGate({ reduction })}
            />
          </div>
          <div className="seq-field-trio">
            <Slider
              label="Attack"
              name="Gate attack"
              value={gate.attack}
              min={0.1}
              max={50}
              step={0.1}
              format={ms}
              onChange={(attack) => setGate({ attack })}
            />
            <Slider
              label="Hold"
              value={gate.hold}
              min={0}
              max={500}
              step={5}
              format={ms}
              onChange={(hold) => setGate({ hold })}
            />
            <Slider
              label="Release"
              name="Gate release"
              value={gate.release}
              min={5}
              max={2000}
              step={5}
              format={ms}
              onChange={(release) => setGate({ release })}
            />
          </div>
        </fieldset>
      )}
      {comp && (
        <fieldset className="seq-audiofx-module" aria-label="Compressor settings">
          <legend>Compressor</legend>
          <div className="seq-field-pair">
            <Slider
              label="Threshold"
              value={comp.threshold}
              min={-60}
              max={0}
              step={1}
              format={(v) => `${v} dBFS`}
              onChange={(threshold) => setComp({ threshold })}
            />
            <Slider
              label="Ratio"
              value={comp.ratio}
              min={1}
              max={20}
              step={0.5}
              format={(v) => `${+v.toFixed(1)}:1`}
              onChange={(ratio) => setComp({ ratio })}
            />
          </div>
          <div className="seq-field-trio">
            <Slider
              label="Attack"
              value={comp.attack}
              min={0.1}
              max={200}
              step={0.1}
              format={ms}
              onChange={(attack) => setComp({ attack })}
            />
            <Slider
              label="Release"
              value={comp.release}
              min={10}
              max={2000}
              step={10}
              format={ms}
              onChange={(release) => setComp({ release })}
            />
            <Slider
              label="Makeup"
              value={comp.makeup}
              min={0}
              max={24}
              step={0.5}
              format={db}
              onChange={(makeup) => setComp({ makeup })}
            />
          </div>
          <p className="seq-subtle">
            A peak at 0 dBFS comes out at{" "}
            {db(compressionDb(0, comp) + comp.makeup).replace(" dB", " dBFS")}. Below{" "}
            {comp.threshold - 3} dBFS nothing is compressed
            {comp.makeup ? `; it's only raised by the ${db(comp.makeup)} makeup` : ""}.
          </p>
        </fieldset>
      )}
      {fx && (
        <p className="seq-subtle">
          {fx.bypass
            ? "Bypassed: the clip plays without these effects."
            : fxActive(fx)
              ? "Order: EQ → gate → compressor, before volume and fades. Press Play to hear changes."
              : "Everything is neutral; move a control to change the sound."}
        </p>
      )}
    </div>
  );
}
