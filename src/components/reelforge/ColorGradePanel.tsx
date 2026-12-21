import { SecondaryControls } from "./SecondaryControls";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  useId,
} from "react";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { Clip } from "@/lib/reelforge/core";
import {
  NEUTRAL_GRADE,
  evalCurve,
  gradeKept,
  neutralCurve,
  periodic,
  type ColorGrade,
  type CurveKind,
  type CurvePoints,
  type Wheel,
  type WheelKind,
} from "@/lib/reelforge/grading/primaries";
import { commit, getState, seek, updateClip, useStore } from "@/lib/reelforge/store";
import {
  DEFAULT_MASK,
  adjacentMaskKey,
  clampMask,
  clearMaskAnimation,
  editMaskAt,
  maskAnimated,
  maskAt,
  maskKeyAt,
  withMaskEase,
  withMaskKey,
  withoutMaskKey,
  type GradeMask,
} from "@/lib/reelforge/grading/mask";
import { applyTrack, type TrackFollow } from "@/lib/reelforge/grading/track";
import { EASES, type Ease } from "@/lib/sequence/keyframes";
import { trackMask, type TrackResult } from "@/lib/reelforge/grading/track-run";
import {
  maskEditTarget,
  setMaskEditTarget,
  useMaskEditTarget,
} from "@/lib/reelforge/grading/mask-edit";

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const round3 = (v: number) => Math.round(v * 1000) / 1000;

// Hue ring that matches wheelChroma: puck angle 0 (right) = red, counter-clockwise → yellow, green…
// CSS conic gradients start at the top and go clockwise, so css angle θ shows hue (90 − θ).
const RING = `conic-gradient(${Array.from({ length: 13 }, (_, i) => {
  const css = i * 30;
  const hue = (((90 - css) % 360) + 360) % 360;
  return `hsl(${hue} 85% 55%) ${css}deg`;
}).join(", ")})`;

function ColorWheel({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Wheel;
  onChange: (w: Wheel, live?: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const fromPointer = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    let x = ((e.clientX - r.left) / r.width) * 2 - 1;
    let y = -(((e.clientY - r.top) / r.height) * 2 - 1);
    const d = Math.hypot(x, y);
    if (d > 1) {
      x /= d;
      y /= d;
    }
    onChange({ ...value, x: round3(x), y: round3(y) });
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const d: Record<string, [number, number]> = {
      ArrowRight: [step, 0],
      ArrowLeft: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    const m = d[e.key];
    if (!m) return;
    e.preventDefault();
    let x = value.x + m[0];
    let y = value.y + m[1];
    const r = Math.hypot(x, y);
    if (r > 1) {
      x /= r;
      y /= r;
    }
    onChange({ ...value, x: round3(x), y: round3(y) });
  };
  const neutral = value.x === 0 && value.y === 0 && value.master === 0;
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="flex w-full items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          {label}
        </span>
        <button
          type="button"
          aria-label={`Reset ${label}`}
          disabled={neutral}
          onClick={() => onChange({ x: 0, y: 0, master: 0 })}
          className="text-muted-foreground hover:text-foreground disabled:opacity-30"
        >
          <RotateCcw className="h-3 w-3" />
        </button>
      </div>
      <div
        ref={ref}
        role="slider"
        tabIndex={0}
        aria-label={`${label} colour`}
        aria-valuetext={`${label}: ${Math.round(Math.hypot(value.x, value.y) * 100)}% toward hue ${Math.round(((Math.atan2(value.y, value.x) * 180) / Math.PI + 360) % 360)}°`}
        onKeyDown={onKey}
        onDoubleClick={() => onChange({ ...value, x: 0, y: 0 })}
        onPointerDown={(e) => {
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          fromPointer(e);
        }}
        onPointerMove={(e) => dragging.current && fromPointer(e)}
        onPointerUp={() => (dragging.current = false)}
        className="relative aspect-square w-full max-w-[124px] cursor-crosshair touch-none rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        style={{ background: RING }}
      >
        <div className="absolute inset-[5px] rounded-full bg-[radial-gradient(circle,#1b1d23_0%,rgba(27,29,35,0.92)_55%,rgba(27,29,35,0.35)_100%)]" />
        <div className="absolute left-1/2 top-[8px] bottom-[8px] w-px -translate-x-1/2 bg-white/10" />
        <div className="absolute top-1/2 left-[8px] right-[8px] h-px -translate-y-1/2 bg-white/10" />
        <div
          className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-black/40 shadow"
          style={{ left: `${50 + value.x * 46}%`, top: `${50 - value.y * 46}%` }}
        />
      </div>
      <input
        type="range"
        aria-label={`${label} master`}
        min={-1}
        max={1}
        step={0.01}
        value={value.master}
        onChange={(e) => onChange({ ...value, master: Number(e.target.value) })}
        onDoubleClick={() => onChange({ ...value, master: 0 })}
        className="w-full accent-[var(--color-primary)]"
      />
      <span className="tc text-[10px] text-muted-foreground">
        {value.master >= 0 ? "+" : ""}
        {value.master.toFixed(2)}
      </span>
    </div>
  );
}

const CURVE_TABS: { id: string; label: string; kinds: CurveKind[] }[] = [
  { id: "custom", label: "Custom", kinds: ["y", "r", "g", "b"] },
  { id: "hueHue", label: "Hue vs Hue", kinds: ["hueHue"] },
  { id: "hueSat", label: "Hue vs Sat", kinds: ["hueSat"] },
  { id: "lumSat", label: "Luma vs Sat", kinds: ["lumSat"] },
];
const STROKE: Record<CurveKind, string> = {
  y: "#e7e9ee",
  r: "#ff5a5a",
  g: "#4ade80",
  b: "#60a5fa",
  hueHue: "#e7e9ee",
  hueSat: "#e7e9ee",
  lumSat: "#e7e9ee",
};

function CurveEditor({
  kind,
  points,
  onChange,
}: {
  kind: CurveKind;
  points: CurvePoints;
  onChange: (p: CurvePoints) => void;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const W = 256;
  const H = 160;
  const wrap = periodic(kind);
  const path = useMemo(() => {
    let d = "";
    for (let i = 0; i <= 64; i++) {
      const x = i / 64;
      const y = clamp(evalCurve(points, x, wrap), 0, 1);
      d += `${i ? "L" : "M"}${x * W},${(1 - y) * H}`;
    }
    return d;
  }, [points, wrap]);
  const toUnit = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [
      clamp((e.clientX - r.left) / r.width, 0, 1),
      clamp(1 - (e.clientY - r.top) / r.height, 0, 1),
    ] as [number, number];
  };
  const sorted = (p: CurvePoints) => [...p].sort((a, b) => a[0] - b[0]);
  const move = (i: number, [x, y]: [number, number]) => {
    const next = points.map((p) => [...p] as [number, number]);
    // tone curves keep their end points pinned to x = 0 / 1
    const pinned = !wrap && (i === 0 || i === points.length - 1);
    const lo = !wrap && i > 0 ? next[i - 1]![0] + 0.01 : 0;
    const hi = !wrap && i < next.length - 1 ? next[i + 1]![0] - 0.01 : 1;
    next[i] = [pinned ? next[i]![0] : round3(clamp(x, lo, hi)), round3(y)];
    onChange(wrap ? sorted(next) : next);
  };
  const background =
    kind === "hueHue" || kind === "hueSat"
      ? "linear-gradient(90deg, hsl(0 70% 35%), hsl(60 70% 35%), hsl(120 70% 35%), hsl(180 70% 35%), hsl(240 70% 35%), hsl(300 70% 35%), hsl(360 70% 35%))"
      : kind === "lumSat"
        ? "linear-gradient(90deg, #000, #888)"
        : "transparent";
  return (
    <div className="space-y-1">
      <svg
        ref={ref}
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label={`${kind} curve. Click to add a point, drag to move, double-click a point to remove it.`}
        className="h-auto w-full touch-none rounded border bg-background/60"
        style={{ background }}
        onPointerDown={(e) => {
          if ((e.target as Element).tagName === "circle") return;
          if (points.length >= 16) {
            toast.message("Curves can have up to 16 points.");
            return;
          }
          const [x, y] = toUnit(e);
          const next = sorted([...points, [round3(x), round3(y)]]);
          onChange(next);
          const idx = next.findIndex((p) => p[0] === round3(x) && p[1] === round3(y));
          setDrag(idx);
          ref.current!.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => drag !== null && move(drag, toUnit(e))}
        onPointerUp={() => setDrag(null)}
      >
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g} stroke="rgba(255,255,255,0.08)">
            <line x1={g * W} x2={g * W} y1={0} y2={H} />
            <line y1={g * H} y2={g * H} x1={0} x2={W} />
          </g>
        ))}
        {wrap || kind === "lumSat" ? (
          <line
            x1={0}
            x2={W}
            y1={H / 2}
            y2={H / 2}
            stroke="rgba(255,255,255,0.25)"
            strokeDasharray="3 3"
          />
        ) : (
          <line x1={0} y1={H} x2={W} y2={0} stroke="rgba(255,255,255,0.15)" strokeDasharray="3 3" />
        )}
        <path d={path} fill="none" stroke={STROKE[kind]} strokeWidth={2} />
        {points.map(([x, y], i) => (
          <circle
            key={i}
            cx={x * W}
            cy={(1 - y) * H}
            r={focus === i || drag === i ? 6 : 4.5}
            fill={STROKE[kind]}
            stroke="#0b0b0d"
            strokeWidth={1.5}
            tabIndex={0}
            role="slider"
            aria-label={`Point ${i + 1} at ${Math.round(x * 100)}%, ${Math.round(y * 100)}%`}
            aria-valuenow={Math.round(y * 100)}
            className="cursor-grab outline-none"
            onFocus={() => setFocus(i)}
            onBlur={() => setFocus(null)}
            onPointerDown={(e) => {
              e.stopPropagation();
              setDrag(i);
              ref.current!.setPointerCapture(e.pointerId);
            }}
            onDoubleClick={() => {
              const canRemove = wrap ? points.length > 1 : i !== 0 && i !== points.length - 1;
              if (canRemove) onChange(points.filter((_, j) => j !== i));
            }}
            onKeyDown={(e) => {
              const s = e.shiftKey ? 0.05 : 0.01;
              const d: Record<string, [number, number]> = {
                ArrowUp: [0, s],
                ArrowDown: [0, -s],
                ArrowLeft: [-s, 0],
                ArrowRight: [s, 0],
              };
              const m = d[e.key];
              if (m) {
                e.preventDefault();
                move(i, [x + m[0], clamp(y + m[1], 0, 1)]);
              } else if (e.key === "Delete" || e.key === "Backspace") {
                const canRemove = wrap ? points.length > 1 : i !== 0 && i !== points.length - 1;
                if (canRemove) onChange(points.filter((_, j) => j !== i));
              }
            }}
          />
        ))}
      </svg>
      <p className="text-[10px] text-muted-foreground">
        {kind === "hueHue"
          ? "Raise or lower a hue to rotate it toward a neighbouring hue."
          : kind === "hueSat"
            ? "Raise a hue to saturate it, lower it to desaturate."
            : kind === "lumSat"
              ? "Saturation by brightness: lower the left end to clean up shadow colour."
              : "Click to add points; drag to shape. Double-click a point to remove it."}
      </p>
    </div>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step = 0.01,
  neutral,
  format = (v: number) => v.toFixed(2),
  onChange,
  disabled,
}: {
  disabled?: boolean | undefined;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  neutral: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block text-xs">
      <span className="flex justify-between">
        <span>{label}</span>
        <span className="tc text-muted-foreground">{format(value)}</span>
      </span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(neutral)}
        className="w-full accent-[var(--color-primary)]"
      />
    </label>
  );
}

/** Resolve-style primaries and curves for the selected Shorts clip. */
export function ColorGradePanel({ clip }: { clip: Clip }) {
  const time = useStore((s) => s.rt.time);
  const inside = time >= clip.start - 1e-3 && time <= clip.end + 1e-3;
  return (
    <GradeControls
      maskClock={{
        t: inside ? time : null,
        seek,
        range: [clip.start, clip.end],
        track: ({ dir, ...req }) => {
          const file = getState().rt.file;
          if (!file) return Promise.reject(new Error("Reload the source video to track."));
          return trackMask({ ...req, file, to: dir > 0 ? clip.end : clip.start, rate: 30 });
        },
      }}
      value={clip.colorGrade}
      onChange={(colorGrade) => updateClip(clip.id, { colorGrade }, `cgrade-${clip.id}`)}
      maskTarget={clip.id}
      onApplyAll={() => {
        commit((p) => ({
          ...p,
          clips: p.clips.map((c) => ({ ...c, colorGrade: clip.colorGrade })),
        }));
        toast.success("Applied this grade to every clip.");
      }}
    />
  );
}

/**
 * Wheels, sliders and curves for any gradable clip. Controlled: `value` in, `onChange` out
 * (undefined when the grade is back to neutral). Shared by the Shorts editor and Sequence Studio.
 */
export function GradeControls({
  value,
  onChange,
  onApplyAll,
  maskTarget,
  maskClock,
}: {
  value: ColorGrade | undefined;
  onChange: (next: ColorGrade | undefined) => void;
  onApplyAll?: (() => void) | undefined;
  /** The clip's id, to edit its mask on the monitor; omitted → sliders only. */
  maskTarget?: string | undefined;
  /** The playhead in the clip's source time, to animate the mask; omitted → no animation. */
  maskClock?: MaskClock | undefined;
}) {
  const g: ColorGrade = value ?? NEUTRAL_GRADE;
  const titleId = useId();
  const [tab, setTab] = useState("custom");
  const [channel, setChannel] = useState<CurveKind>("y");
  const set = (patch: Partial<ColorGrade>) => {
    const next: ColorGrade = { ...g, ...patch };
    onChange(gradeKept(next) ? next : undefined);
  };
  const setWheel = (k: WheelKind) => (w: Wheel) => set({ [k]: w } as Partial<ColorGrade>);
  const activeTab = CURVE_TABS.find((t) => t.id === tab)!;
  const kind: CurveKind = activeTab.kinds.length > 1 ? channel : activeTab.kinds[0]!;
  const pts = g.curves[kind] ?? neutralCurve(kind);
  const setCurve = (p: CurvePoints) => set({ curves: { ...g.curves, [kind]: p } });

  return (
    <section aria-labelledby={titleId} className="space-y-4 rounded-lg border p-3">
      <div className="flex items-center justify-between">
        <h3 id={titleId} className="text-xs font-semibold">
          Colour wheels &amp; curves
        </h3>
        <div className="flex gap-1">
          {onApplyAll && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-[11px]"
              disabled={!value}
              onClick={onApplyAll}
            >
              Apply to all
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[11px]"
            disabled={!value}
            onClick={() => onChange(undefined)}
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </Button>
        </div>
      </div>

      <div className="space-y-1" role="group" aria-label="Basic correction">
        <h4 className="text-[11px] font-semibold">Basic</h4>
        <div className="grid grid-cols-2 gap-x-3 gap-y-2">
          <Slider
            label="Exposure"
            value={g.exposure ?? 0}
            min={-3}
            max={3}
            step={0.05}
            neutral={0}
            format={(v) => `${v > 0 ? "+" : ""}${v.toFixed(2)} EV`}
            onChange={(v) => set({ exposure: v })}
          />
          <Slider
            label="Vibrance"
            value={g.vibrance ?? 0}
            min={-1}
            max={1}
            neutral={0}
            format={signed}
            onChange={(v) => set({ vibrance: v })}
          />
          <Slider
            label="Highlights"
            value={g.highlights ?? 0}
            min={-1}
            max={1}
            neutral={0}
            format={signed}
            onChange={(v) => set({ highlights: v })}
          />
          <Slider
            label="Shadows"
            value={g.shadows ?? 0}
            min={-1}
            max={1}
            neutral={0}
            format={signed}
            onChange={(v) => set({ shadows: v })}
          />
          <Slider
            label="Whites"
            value={g.whites ?? 0}
            min={-1}
            max={1}
            neutral={0}
            format={signed}
            onChange={(v) => set({ whites: v })}
          />
          <Slider
            label="Blacks"
            value={g.blacks ?? 0}
            min={-1}
            max={1}
            neutral={0}
            format={signed}
            onChange={(v) => set({ blacks: v })}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-4">
        <ColorWheel label="Lift" value={g.lift} onChange={setWheel("lift")} />
        <ColorWheel label="Gamma" value={g.gamma} onChange={setWheel("gamma")} />
        <ColorWheel label="Gain" value={g.gain} onChange={setWheel("gain")} />
        <ColorWheel label="Offset" value={g.offset} onChange={setWheel("offset")} />
      </div>
      <p className="text-[10px] leading-relaxed text-muted-foreground">
        Lift = shadows, Gamma = midtones, Gain = highlights, Offset = everything. Drag the puck
        toward a colour; the slider under each wheel brightens or darkens that range. Double-click
        to reset.
      </p>

      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        <Slider
          label="Temperature"
          value={g.temperature}
          min={-1}
          max={1}
          neutral={0}
          onChange={(v) => set({ temperature: v })}
        />
        <Slider
          label="Tint"
          value={g.tint}
          min={-1}
          max={1}
          neutral={0}
          onChange={(v) => set({ tint: v })}
        />
        <Slider
          label="Contrast"
          value={g.contrast}
          min={0}
          max={2}
          neutral={1}
          onChange={(v) => set({ contrast: v })}
        />
        <Slider
          label="Pivot"
          value={g.pivot}
          min={0}
          max={1}
          neutral={0.435}
          onChange={(v) => set({ pivot: v })}
        />
        <Slider
          label="Saturation"
          value={g.saturation}
          min={0}
          max={2}
          neutral={1}
          format={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => set({ saturation: v })}
        />
      </div>

      <MaskControls
        mask={g.mask}
        onChange={(mask) => set({ mask })}
        target={maskTarget}
        clock={maskClock}
      />

      <div className="space-y-2">
        <div role="tablist" aria-label="Curve type" className="flex flex-wrap gap-1">
          {CURVE_TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className="rounded px-2 py-1 text-[11px] text-muted-foreground aria-selected:bg-white/10 aria-selected:text-foreground"
            >
              {t.label}
            </button>
          ))}
        </div>
        {activeTab.kinds.length > 1 && (
          <div className="flex items-center gap-1" role="radiogroup" aria-label="Curve channel">
            {activeTab.kinds.map((k) => (
              <button
                key={k}
                role="radio"
                aria-checked={channel === k}
                onClick={() => setChannel(k)}
                className="h-6 w-7 rounded border text-[11px] font-semibold uppercase aria-checked:border-foreground"
                style={{ color: STROKE[k] }}
              >
                {k}
              </button>
            ))}
          </div>
        )}
        <CurveEditor key={kind} kind={kind} points={pts} onChange={setCurve} />
        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-[11px]"
          disabled={!g.curves[kind]}
          onClick={() => {
            const { [kind]: _drop, ...rest } = g.curves;
            set({ curves: rest });
          }}
        >
          <RotateCcw className="h-3 w-3" />
          Reset this curve
        </Button>
      </div>
      <SecondaryControls
        value={g.secondary}
        onChange={(secondary) => set({ secondary })}
        target={maskTarget}
      />
      <p className="text-[10px] leading-relaxed text-muted-foreground">
        Order: basic → wheels → curves → HSL secondary (all inside the mask, if any) → look. Preview
        and export use the same GPU pass.
      </p>
    </section>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const signed = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v * 100)}`;

/** The playhead as the mask sees it: source seconds (null when it's outside the clip). */
export interface MaskClock {
  t: number | null;
  seek: (t: number) => void;
  /** The clip's source range, for key navigation. */
  range: [number, number];
  /**
   * Follow the picture under the mask from the playhead to the clip's start (-1) or end (1);
   * omitted when the clip can't be tracked (a still image).
   */
  track?:
    | ((req: {
        mask: GradeMask;
        from: number;
        dir: -1 | 1;
        follow: TrackFollow;
        signal: AbortSignal;
        onProgress: (fraction: number) => void;
      }) => Promise<TrackResult>)
    | undefined;
}

let lastFollow: TrackFollow = { scale: true, rotate: true };

/** Mask (power window): limit the wheels and curves to an ellipse or rectangle of the picture. */
function MaskControls({
  mask,
  onChange,
  target,
  clock,
}: {
  mask: GradeMask | undefined;
  onChange: (mask: GradeMask | undefined) => void;
  target: string | undefined;
  clock: MaskClock | undefined;
}) {
  const editing = useMaskEditTarget();
  const onMonitor = !!target && !!mask && editing === target;
  // Leaving the panel (another clip, another tab) ends on-monitor editing.
  useEffect(
    () => () => {
      if (target && maskEditTarget() === target) setMaskEditTarget(null);
    },
    [target],
  );
  const t = clock?.t ?? null;
  const animated = maskAnimated(mask);
  // What the sliders show and edit: the mask at the playhead.
  const shown = mask ? maskAt(mask, t) : undefined;
  const locked = animated && t === null;
  const set = (patch: Partial<GradeMask>) =>
    onChange(
      mask
        ? editMaskAt(mask, t, clampMask({ ...shown!, ...patch }))
        : clampMask({ ...DEFAULT_MASK, ...patch }),
    );
  const keyHere = mask && t !== null ? maskKeyAt(mask, t) : undefined;
  const [lo, hi] = clock?.range ?? [0, 0];
  const prev = mask && t !== null ? adjacentMaskKey(mask, t, -1, lo, hi) : undefined;
  const next = mask && t !== null ? adjacentMaskKey(mask, t, 1, lo, hi) : undefined;
  const keyCount = mask?.keys?.length ?? 0;
  const navBtn = "h-7 px-2 text-[11px]";
  // Tracking: runs for a few seconds; the latest mask/onChange are applied when it ends.
  const [tracking, setTracking] = useState<{ dir: -1 | 1; progress: number } | null>(null);
  const trackAbort = useRef<AbortController | null>(null);
  const latest = useRef({ mask, onChange });
  latest.current = { mask, onChange };
  useEffect(() => () => trackAbort.current?.abort(), []);
  // What tracking follows besides position; remembered while the app is open.
  const [follow, setFollowState] = useState<TrackFollow>(lastFollow);
  const setFollow = (patch: Partial<TrackFollow>) => {
    lastFollow = { ...follow, ...patch };
    setFollowState(lastFollow);
  };
  const track = async (dir: -1 | 1) => {
    if (!clock?.track || !mask || t === null) return;
    const ctrl = new AbortController();
    trackAbort.current = ctrl;
    setTracking({ dir, progress: 0 });
    try {
      const res = await clock.track({
        mask,
        from: t,
        dir,
        follow,
        signal: ctrl.signal,
        onProgress: (progress) => setTracking({ dir, progress }),
      });
      const now = latest.current;
      if (!now.mask) return;
      const next = applyTrack(now.mask, t, res.points);
      now.onChange(next);
      const span = res.points.length > 1 ? Math.abs(res.points.at(-1)!.t - t) : 0;
      const added = (next.keys?.length ?? 0) - (now.mask.keys?.length ?? 0);
      const msg = `Tracked ${span.toFixed(1)} s ${dir > 0 ? "forward" : "backward"}${added > 0 ? ` (${added} key${added === 1 ? "" : "s"} added)` : ""}.`;
      if (res.lost !== null)
        toast.warning(
          `${msg} Lost the subject at ${res.lost.toFixed(2)} s of the source; adjust the mask there and track again.`,
        );
      else toast.success(msg);
    } catch (e) {
      if (!ctrl.signal.aborted) toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      if (trackAbort.current === ctrl) {
        trackAbort.current = null;
        setTracking(null);
      }
    }
  };
  return (
    <div className="space-y-2" role="group" aria-label="Mask">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">Mask</span>
        <select
          aria-label="Mask shape"
          className="rounded border bg-background px-1.5 py-1 text-[11px]"
          value={mask?.shape ?? "none"}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "none") {
              if (target && editing === target) setMaskEditTarget(null);
              onChange(undefined);
            } else {
              set({ shape: v as GradeMask["shape"] });
              if (target && !mask) setMaskEditTarget(target);
            }
          }}
        >
          <option value="none">Whole picture</option>
          <option value="ellipse">Ellipse</option>
          <option value="rect">Rectangle</option>
        </select>
      </div>
      {mask && shown && (
        <>
          <div className="grid grid-cols-2 gap-x-3 gap-y-2">
            <Slider
              label="Mask X"
              step={0.001}
              value={shown.x}
              min={-0.5}
              max={1.5}
              neutral={0.5}
              format={pct}
              disabled={locked}
              onChange={(x) => set({ x })}
            />
            <Slider
              label="Mask Y"
              step={0.001}
              value={shown.y}
              min={-0.5}
              max={1.5}
              neutral={0.5}
              format={pct}
              disabled={locked}
              onChange={(y) => set({ y })}
            />
            <Slider
              label="Mask width"
              step={0.001}
              value={shown.w}
              min={0.02}
              max={2}
              neutral={DEFAULT_MASK.w}
              format={pct}
              disabled={locked}
              onChange={(w) => set({ w })}
            />
            <Slider
              label="Mask height"
              step={0.001}
              value={shown.h}
              min={0.02}
              max={2}
              neutral={DEFAULT_MASK.h}
              format={pct}
              disabled={locked}
              onChange={(h) => set({ h })}
            />
            <Slider
              label="Mask rotation"
              value={shown.rotation}
              min={-180}
              max={180}
              step={1}
              neutral={0}
              format={(v) => `${Math.round(v)}°`}
              disabled={locked}
              onChange={(rotation) => set({ rotation })}
            />
            <Slider
              label="Soft edge"
              value={shown.feather}
              min={0}
              max={1}
              neutral={DEFAULT_MASK.feather}
              format={pct}
              disabled={locked}
              onChange={(feather) => set({ feather })}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                checked={mask.invert}
                onChange={(e) => set({ invert: e.target.checked })}
              />
              Invert (grade outside)
            </label>
            {target && (
              <Button
                size="sm"
                variant={onMonitor ? "default" : "outline"}
                className="ml-auto h-7 px-2 text-[11px]"
                aria-pressed={onMonitor}
                onClick={() => setMaskEditTarget(onMonitor ? null : target)}
              >
                {onMonitor ? "Done editing" : "Edit on monitor"}
              </Button>
            )}
          </div>
          {clock && (
            <div className="space-y-1.5 rounded border border-dashed p-2">
              <div
                className="flex flex-wrap items-center gap-1"
                role="group"
                aria-label="Mask animation"
              >
                <Button
                  size="sm"
                  variant="ghost"
                  className={navBtn}
                  aria-label="Previous mask key"
                  disabled={prev === undefined}
                  onClick={() => prev !== undefined && clock.seek(prev)}
                >
                  ◀
                </Button>
                <Button
                  size="sm"
                  variant={keyHere ? "default" : "outline"}
                  className={navBtn}
                  aria-pressed={!!keyHere}
                  disabled={t === null}
                  onClick={() => {
                    if (t === null) return;
                    try {
                      onChange(keyHere ? withoutMaskKey(mask, t) : withMaskKey(mask, t));
                    } catch (e) {
                      toast.error(e instanceof Error ? e.message : String(e));
                    }
                  }}
                >
                  {keyHere ? "◆ Remove key" : "◇ Add key"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className={navBtn}
                  aria-label="Next mask key"
                  disabled={next === undefined}
                  onClick={() => next !== undefined && clock.seek(next)}
                >
                  ▶
                </Button>
                {keyHere && mask.keys!.some((k) => k.t > keyHere.t) && (
                  // How the mask moves from this key to the next.
                  <select
                    aria-label="Mask key easing"
                    title="How the mask moves from this key to the next"
                    className="rounded border bg-background px-1.5 py-1 text-[11px]"
                    value={keyHere.ease ?? "linear"}
                    onChange={(e) => onChange(withMaskEase(mask, t!, e.target.value as Ease))}
                  >
                    {EASES.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.label}
                      </option>
                    ))}
                  </select>
                )}
                <span className="text-[11px] text-muted-foreground">
                  {keyCount ? `${keyCount} key${keyCount === 1 ? "" : "s"}` : "Not animated"}
                </span>
                {animated && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto h-7 px-2 text-[11px]"
                    onClick={() => onChange(clearMaskAnimation(mask, t))}
                  >
                    Stop animating
                  </Button>
                )}
              </div>
              {clock.track && (
                <div
                  className="flex flex-wrap items-center gap-1"
                  role="group"
                  aria-label="Mask tracking"
                >
                  <Button
                    size="sm"
                    variant="outline"
                    className={navBtn}
                    disabled={t === null || !!tracking}
                    onClick={() => void track(-1)}
                  >
                    Track ◀
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className={navBtn}
                    disabled={t === null || !!tracking}
                    onClick={() => void track(1)}
                  >
                    Track ▶
                  </Button>
                  {tracking ? (
                    <>
                      <span className="text-[11px] tc text-muted-foreground" role="status">
                        Tracking {tracking.dir > 0 ? "forward" : "backward"}…{" "}
                        {Math.round(tracking.progress * 100)}%
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="ml-auto h-7 px-2 text-[11px]"
                        onClick={() => trackAbort.current?.abort()}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <span className="text-[10px] text-muted-foreground">
                      Follows the subject from the playhead and adds keys.
                    </span>
                  )}
                  <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                    <span className="text-muted-foreground">Also follow</span>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={follow.scale}
                        disabled={!!tracking}
                        onChange={(e) => setFollow({ scale: e.target.checked })}
                      />
                      Size
                    </label>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={follow.rotate}
                        disabled={!!tracking}
                        onChange={(e) => setFollow({ rotate: e.target.checked })}
                      />
                      Rotation
                    </label>
                  </div>
                </div>
              )}
              <p className="text-[10px] leading-relaxed text-muted-foreground">
                {locked
                  ? "Move the playhead over this clip to edit its animated mask."
                  : animated
                    ? "Moving or resizing the mask (here or on the monitor) sets a key at the playhead; between keys it glides."
                    : "To follow a moving subject: Add key, move the playhead, then move the mask — each change adds a key. Keys stay with the footage when you trim or split."}
              </p>
            </div>
          )}
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            The wheels and curves apply inside the shape (outside when inverted); a look still
            applies to the whole picture. The mask follows the clip when it moves or is cropped.
          </p>
        </>
      )}
    </div>
  );
}
