import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { matteView, onMatteView, setMatteView } from "@/lib/reelforge/grading/job";
import { NEW_SECONDARY, rgbToHsv, type Secondary } from "@/lib/reelforge/grading/primaries";

/** Chromium's screen colour picker; not in every browser. */
type EyeDropperCtor = new () => { open: () => Promise<{ sRGBHex: string }> };
const eyeDropper = () => (globalThis as { EyeDropper?: EyeDropperCtor }).EyeDropper;

const pct = (v: number) => `${Math.round(v * 100)}%`;
const signedPct = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`;
/** Hue swatch for a turn, at full saturation. */
const hueColor = (turns: number) => `hsl(${Math.round(turns * 360)} 90% 50%)`;

function Range({
  label,
  value,
  min,
  max,
  step = 0.01,
  neutral,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  neutral: number;
  format: (v: number) => string;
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
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(neutral)}
        className="w-full accent-[var(--color-primary)]"
      />
    </label>
  );
}

/**
 * HSL secondary: qualify a hue / saturation / luma range of the clip's own colours, then shift
 * its hue, saturation and lightness. "Show matte" shows the selection in the preview only.
 */
export function SecondaryControls({
  value,
  onChange,
  target,
}: {
  value: Secondary | undefined;
  onChange: (next: Secondary | undefined) => void;
  /** The clip's id, for the matte view; omitted → no matte view. */
  target?: string | undefined;
}) {
  const [matteOn, setMatteOn] = useState(() => !!target && matteView() === target);
  useEffect(() => onMatteView(() => setMatteOn(!!target && matteView() === target)), [target]);
  // Leaving the clip (or removing the secondary) turns its matte view off.
  useEffect(
    () => () => {
      if (target && matteView() === target) setMatteView(null);
    },
    [target],
  );
  useEffect(() => {
    if (!value && target && matteView() === target) setMatteView(null);
  }, [value, target]);
  const [picking, setPicking] = useState(false);
  const Picker = eyeDropper();

  if (!value)
    return (
      <div className="space-y-1">
        <h4 className="text-[11px] font-semibold">HSL secondary</h4>
        <p className="text-[10px] leading-relaxed text-muted-foreground">
          Pick out one colour range — a sky, skin, a shirt — and change only that.
        </p>
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2 text-[11px]"
          onClick={() => onChange({ ...NEW_SECONDARY })}
        >
          Add HSL secondary
        </Button>
      </div>
    );
  const q = value;
  const set = (patch: Partial<Secondary>) => onChange({ ...q, ...patch });
  return (
    <div className="space-y-2" role="group" aria-label="HSL secondary">
      <div className="flex items-center justify-between">
        <h4 className="text-[11px] font-semibold">HSL secondary</h4>
        <div className="flex gap-1">
          {target && (
            <Button
              size="sm"
              variant={matteOn ? "default" : "ghost"}
              className="h-7 px-2 text-[11px]"
              aria-pressed={matteOn}
              title="Show what the qualifier selects (white) in the preview; exports are never affected"
              onClick={() => setMatteView(matteOn ? null : target)}
            >
              Show matte
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-[11px]"
            onClick={() => onChange(undefined)}
          >
            <RotateCcw className="h-3 w-3" />
            Remove
          </Button>
        </div>
      </div>
      <p className="text-[10px] font-medium text-muted-foreground">
        Qualifier (selects by the clip's own colours)
      </p>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Range
            label="Hue"
            value={Math.round(q.hue * 360)}
            min={0}
            max={360}
            step={1}
            neutral={Math.round(NEW_SECONDARY.hue * 360)}
            format={(v) => `${v}°`}
            onChange={(v) => set({ hue: (v % 360) / 360 })}
          />
        </div>
        <span
          aria-hidden
          className="mb-1 h-4 w-4 shrink-0 rounded-full border"
          style={{ background: hueColor(q.hue) }}
        />
        {Picker && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-[11px]"
            disabled={picking}
            title="Click a colour on screen to centre the hue on it"
            onClick={() => {
              setPicking(true);
              new Picker()
                .open()
                .then((r) => {
                  const n = parseInt(r.sRGBHex.slice(1, 7), 16);
                  const [h, s] = rgbToHsv([
                    ((n >> 16) & 255) / 255,
                    ((n >> 8) & 255) / 255,
                    (n & 255) / 255,
                  ]);
                  if (s > 0.02) set({ hue: h });
                })
                .catch(() => {}) // Esc cancels.
                .finally(() => setPicking(false));
            }}
          >
            {picking ? "Picking…" : "Pick"}
          </Button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        <Range
          label="Hue width"
          value={Math.round(q.hueWidth * 360)}
          min={0}
          max={180}
          step={1}
          neutral={Math.round(NEW_SECONDARY.hueWidth * 360)}
          format={(v) => (v >= 180 ? "All hues" : `±${v}°`)}
          onChange={(v) => set({ hueWidth: v / 360 })}
        />
        <Range
          label="Softness"
          value={q.softness}
          min={0}
          max={1}
          neutral={NEW_SECONDARY.softness}
          format={pct}
          onChange={(softness) => set({ softness })}
        />
        <Range
          label="Saturation from"
          value={q.satLo}
          min={0}
          max={1}
          neutral={NEW_SECONDARY.satLo}
          format={pct}
          onChange={(satLo) => set({ satLo, satHi: Math.max(satLo, q.satHi) })}
        />
        <Range
          label="Saturation to"
          value={q.satHi}
          min={0}
          max={1}
          neutral={1}
          format={pct}
          onChange={(satHi) => set({ satHi, satLo: Math.min(satHi, q.satLo) })}
        />
        <Range
          label="Luma from"
          value={q.lumLo}
          min={0}
          max={1}
          neutral={0}
          format={pct}
          onChange={(lumLo) => set({ lumLo, lumHi: Math.max(lumLo, q.lumHi) })}
        />
        <Range
          label="Luma to"
          value={q.lumHi}
          min={0}
          max={1}
          neutral={1}
          format={pct}
          onChange={(lumHi) => set({ lumHi, lumLo: Math.min(lumHi, q.lumLo) })}
        />
      </div>
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={!!q.invert}
          onChange={(e) => set({ invert: e.target.checked || undefined })}
        />
        Invert (adjust everything else)
      </label>
      <p className="text-[10px] font-medium text-muted-foreground">Adjust the selection</p>
      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        <Range
          label="Hue shift"
          value={Math.round(q.hueShift * 360)}
          min={-180}
          max={180}
          step={1}
          neutral={0}
          format={(v) => `${v > 0 ? "+" : ""}${v}°`}
          onChange={(v) => set({ hueShift: v / 360 })}
        />
        <Range
          label="Selection saturation"
          value={q.saturation}
          min={0}
          max={2}
          neutral={1}
          format={pct}
          onChange={(saturation) => set({ saturation })}
        />
        <Range
          label="Lightness"
          value={q.lightness}
          min={-0.5}
          max={0.5}
          neutral={0}
          format={signedPct}
          onChange={(lightness) => set({ lightness })}
        />
      </div>
    </div>
  );
}
