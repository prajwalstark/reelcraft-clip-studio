import { useState } from "react";
import { type Item, type Sequence, patchItem } from "@/lib/sequence/model";
import {
  BLENDS,
  BLUE_SCREEN,
  type BlendMode,
  type ChromaKey,
  DEFAULT_KEY,
  GREEN_SCREEN,
} from "@/lib/sequence/compositing";

/** Chromium's screen colour picker; not in every browser. */
type EyeDropperCtor = new () => { open: () => Promise<{ sRGBHex: string }> };
const eyeDropper = () =>
  (globalThis as { EyeDropper?: EyeDropperCtor }).EyeDropper as EyeDropperCtor | undefined;

const GROUPS = [...new Set(BLENDS.map((b) => b.group))];

/** Blend mode (any visual clip) and chroma key (media clips). */
export function CompositingControls({
  clip,
  commit,
}: {
  clip: Item;
  commit: (fn: (s: Sequence) => Sequence, key?: string) => boolean;
}) {
  const [picking, setPicking] = useState(false);
  const key = clip.key;
  const setKey = (next: ChromaKey | undefined) =>
    commit((s) => patchItem(s, clip.id, { key: next }), `key-${clip.id}`);
  const tune = (patch: Partial<ChromaKey>) => key && setKey({ ...key, ...patch });
  const slider = (label: string, field: "similarity" | "smoothness" | "spill") =>
    key && (
      <label className="seq-field seq-slider">
        <span>
          {label}
          <output>{Math.round(key[field] * 100)}%</output>
        </span>
        <input
          type="range"
          aria-label={`Key ${label.toLowerCase()}`}
          min={0}
          max={100}
          value={Math.round(key[field] * 100)}
          onChange={(e) => tune({ [field]: Number(e.target.value) / 100 })}
        />
      </label>
    );
  const Picker = eyeDropper();
  return (
    <div className="seq-compositing" role="group" aria-label="Compositing">
      <label className="seq-field">
        Blend mode
        <select
          aria-label="Blend mode"
          value={clip.blend ?? "normal"}
          onChange={(e) => {
            const v = e.target.value as BlendMode;
            commit(
              (s) => patchItem(s, clip.id, { blend: v === "normal" ? undefined : v }),
              `blend-${clip.id}`,
            );
          }}
        >
          {GROUPS.map((g) => (
            <optgroup key={g} label={g}>
              {BLENDS.filter((b) => b.group === g).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {!clip.title && (
        <>
          <div className="seq-checks">
            <label>
              <input
                type="checkbox"
                checked={!!key}
                onChange={(e) => setKey(e.target.checked ? { ...DEFAULT_KEY } : undefined)}
              />
              Green / blue screen key
            </label>
          </div>
          {key && (
            <div className="seq-key">
              <div className="seq-key-colour">
                <label className="seq-field">
                  Screen colour
                  <input
                    type="color"
                    aria-label="Key colour"
                    value={key.color}
                    onChange={(e) => tune({ color: e.target.value.toLowerCase() })}
                  />
                </label>
                <button
                  type="button"
                  aria-pressed={key.color === GREEN_SCREEN}
                  onClick={() => tune({ color: GREEN_SCREEN })}
                >
                  Green
                </button>
                <button
                  type="button"
                  aria-pressed={key.color === BLUE_SCREEN}
                  onClick={() => tune({ color: BLUE_SCREEN })}
                >
                  Blue
                </button>
                {Picker && (
                  <button
                    type="button"
                    disabled={picking}
                    title="Click the screen colour in the program monitor"
                    onClick={() => {
                      setPicking(true);
                      new Picker()
                        .open()
                        .then((r) => tune({ color: r.sRGBHex.toLowerCase().slice(0, 7) }))
                        .catch(() => {}) // Esc cancels.
                        .finally(() => setPicking(false));
                    }}
                  >
                    {picking ? "Picking…" : "Pick"}
                  </button>
                )}
              </div>
              {slider("Similarity", "similarity")}
              {slider("Softness", "smoothness")}
              {slider("Spill", "spill")}
              <p className="seq-subtle">
                Raise Similarity until the screen is gone, Softness for smooth edges, and Spill to
                take the screen's tint off hair and edges. Put the background on a lower track.
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
