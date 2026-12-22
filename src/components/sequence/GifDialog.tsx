import { useEffect, useId, useRef, useState } from "react";
import {
  DEFAULT_GIF,
  GIF_RATES,
  GIF_SIZES,
  type GifOptions,
  MAX_GIF_FRAMES,
  gifSize,
  gifTiming,
  hasMarks,
} from "@/lib/sequence/gif";
import type { Sequence } from "@/lib/sequence/model";

const PREF = "reelcraft.seq-gif";
type Saved = Omit<GifOptions, "range">;
function saved(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(PREF) ?? "null") as Partial<Saved> | null;
    return {
      size: GIF_SIZES.find((x) => x === v?.size) ?? DEFAULT_GIF.size,
      fps: GIF_RATES.find((x) => x === v?.fps) ?? DEFAULT_GIF.fps,
      dither: typeof v?.dither === "boolean" ? v.dither : DEFAULT_GIF.dither,
      loop: typeof v?.loop === "boolean" ? v.loop : DEFAULT_GIF.loop,
    };
  } catch {
    const { range: _, ...rest } = DEFAULT_GIF;
    return rest;
  }
}

const seconds = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} s`;

/** Options for an animated GIF of the sequence or its In/Out range; the studio runs the export. */
export function GifDialog({
  sequence,
  onExport,
  onClose,
}: {
  sequence: Sequence;
  onExport: (options: GifOptions) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const marks = hasMarks(sequence);
  const [range, setRange] = useState<GifOptions["range"]>(marks ? "marks" : "all");
  const [o, setO] = useState<Saved>(saved);
  const set = (patch: Partial<Saved>) => {
    const next = { ...o, ...patch };
    setO(next);
    try {
      localStorage.setItem(PREF, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("input:not(:disabled), button")?.focus();
  }, []);
  const options: GifOptions = { ...o, range };
  const timing = gifTiming(sequence, options);
  const whole = gifTiming(sequence, { ...options, range: "all" });
  const markRange = gifTiming(sequence, { ...options, range: "marks" });
  const size = gifSize(sequence, o.size);
  const tooLong = timing.frames.length > MAX_GIF_FRAMES;

  return (
    <div className="seq-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-h`}
        className="seq-dialog seq-gif"
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <h2 id={`${uid}-h`}>Export GIF</h2>
        <p className="seq-subtle">
          An animated GIF for chats, docs and previews: no sound, and at most 256 colours.
        </p>
        <fieldset>
          <legend>Range</legend>
          <label>
            <input
              type="radio"
              name={`${uid}-range`}
              checked={range === "all"}
              onChange={() => setRange("all")}
            />
            <span>
              Whole sequence<small> · {seconds(whole.seconds)}</small>
            </span>
          </label>
          <label className={marks ? "" : "unavailable"}>
            <input
              type="radio"
              name={`${uid}-range`}
              checked={range === "marks"}
              disabled={!marks}
              onChange={() => setRange("marks")}
            />
            <span>
              In to Out
              <small> · {marks ? seconds(markRange.seconds) : "mark In / Out (I, O) first"}</small>
            </span>
          </label>
        </fieldset>
        <fieldset>
          <legend>Picture</legend>
          <label className="seq-field">
            Size
            <select
              value={o.size}
              onChange={(e) => set({ size: Number(e.target.value) as Saved["size"] })}
            >
              {GIF_SIZES.map((v) => {
                const d = gifSize(sequence, v);
                return (
                  <option key={v} value={v}>
                    {d.width} × {d.height}
                  </option>
                );
              })}
            </select>
          </label>
          <label className="seq-field">
            Frame rate
            <select
              value={Math.min(o.fps, sequence.fps)}
              onChange={(e) => set({ fps: Number(e.target.value) as Saved["fps"] })}
            >
              {GIF_RATES.filter((v) => v <= sequence.fps).map((v) => (
                <option key={v} value={v}>
                  {v} fps
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={o.dither}
              onChange={(e) => set({ dither: e.target.checked })}
            />
            <span>
              Dither<small> · smoother gradients, slightly larger file</small>
            </span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={o.loop}
              onChange={(e) => set({ loop: e.target.checked })}
            />
            <span>Loop forever</span>
          </label>
        </fieldset>
        <p className={tooLong ? "seq-error" : "seq-subtle"} role={tooLong ? "alert" : undefined}>
          {timing.frames.length} frames · {seconds(timing.seconds)} · {size.width} × {size.height}
          {tooLong
            ? ` — over the ${MAX_GIF_FRAMES}-frame limit: mark a shorter In/Out range or lower the frame rate.`
            : ""}
        </p>
        <div className="seq-actions seq-dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="seq-primary"
            disabled={!timing.frames.length || tooLong}
            onClick={() => onExport(options)}
          >
            Export GIF
          </button>
        </div>
      </div>
    </div>
  );
}
