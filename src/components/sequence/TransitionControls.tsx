import { useState } from "react";
import {
  type Item,
  type Sequence,
  addTransition,
  removeTransition,
  transitionFrames,
} from "@/lib/sequence/model";
import {
  EDGES,
  TRANSITIONS,
  directional,
  type Edge,
  type TransitionKind,
} from "@/lib/sequence/transitions";

/** Transition from the previous clip on the track: style, direction, length, add/remove. */
export function TransitionControls({
  sequence,
  clip,
  commit,
}: {
  sequence: Sequence;
  clip: Item;
  commit: (fn: (s: Sequence) => Sequence, key?: string) => boolean;
}) {
  const frames = transitionFrames(sequence, clip);
  const has = frames > 0 && !!clip.transition;
  // Style chosen before a transition exists.
  const [draft, setDraft] = useState<{ kind: TransitionKind; edge: Edge }>({
    kind: "crossfade",
    edge: "left",
  });
  const kind = has ? (clip.transition!.kind ?? "crossfade") : draft.kind;
  const edge = has ? (clip.transition!.edge ?? "left") : draft.edge;
  const seconds = has ? frames / sequence.fps : 0.5;
  const hasPrevious = sequence.items.some(
    (x) => x.track === clip.track && x.id !== clip.id && x.start < clip.start,
  );
  const restyle = (patch: Partial<{ kind: TransitionKind; edge: Edge; seconds: number }>) => {
    const next = { kind, edge, seconds, ...patch };
    if (has)
      commit(
        (s) => addTransition(s, clip.id, next.seconds, { kind: next.kind, edge: next.edge }),
        `transition-${clip.id}`,
      );
    else setDraft({ kind: next.kind, edge: next.edge });
  };
  if (!hasPrevious)
    return (
      <p className="seq-subtle">
        Transitions go between two clips on a track: select the later clip.
      </p>
    );
  return (
    <div className="seq-transition" role="group" aria-label="Transition from previous clip">
      <span className="seq-transition-title">Transition from previous</span>
      <div className="seq-field-pair">
        <label className="seq-field">
          Style
          <select
            aria-label="Transition style"
            value={kind}
            onChange={(e) => restyle({ kind: e.target.value as TransitionKind })}
          >
            {TRANSITIONS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        {directional(kind) && (
          <label className="seq-field">
            Direction
            <select
              aria-label="Transition direction"
              value={edge}
              onChange={(e) => restyle({ edge: e.target.value as Edge })}
            >
              {EDGES.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {has ? (
        <div className="seq-field-pair">
          <label className="seq-field">
            Length (frames)
            <input
              type="number"
              aria-label="Transition length (frames)"
              min={1}
              step={1}
              value={frames}
              onChange={(e) => {
                const v = Math.round(Number(e.target.value));
                if (Number.isFinite(v) && v >= 1) restyle({ seconds: v / sequence.fps });
              }}
            />
          </label>
          <button type="button" onClick={() => commit((s) => removeTransition(s, clip.id))}>
            Remove transition
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() =>
            commit((s) => addTransition(s, clip.id, 0.5, { kind: draft.kind, edge: draft.edge }))
          }
        >
          Add transition · 0.5 s
        </button>
      )}
    </div>
  );
}
