import { useEffect, useId, useRef, useState } from "react";
import {
  type AttrGroup,
  type Copied,
  type Targets,
  GROUPS,
  copyableGroups,
  groupOf,
  targetIds,
} from "@/lib/sequence/attributes";
import { type Sequence } from "@/lib/sequence/model";

const PREF = "reelcraft.seq-paste-groups";
function savedGroups(): AttrGroup[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(PREF) ?? "null");
    return Array.isArray(v) ? v.filter((g) => GROUPS.some((x) => x.id === g)) : null;
  } catch {
    return null;
  }
}

/**
 * Choose which of the copied clip's settings to paste, and onto which clips. Groups the copied
 * clip doesn't have, or that none of the target clips can take, are shown disabled.
 */
export function PasteAttributesDialog({
  sequence,
  copied,
  selected,
  onPaste,
  onClose,
}: {
  sequence: Sequence;
  copied: Copied;
  /** Selected clip ids (primary first). */
  selected: string[];
  onPaste: (ids: string[], groups: AttrGroup[], stretch: boolean) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const source = copied.item;
  const available = copyableGroups(sequence, source);
  const [scope, setScope] = useState<Targets>("selected");
  const [stretch, setStretch] = useState(false);
  const [groups, setGroups] = useState<AttrGroup[]>(
    () => savedGroups()?.filter((g) => available.includes(g)) ?? available,
  );
  const ids = targetIds(sequence, source, scope, selected).filter((id) => id !== source.id);
  const targets = sequence.items.filter((c) => ids.includes(c.id));
  const takes = (g: AttrGroup) => targets.some((c) => groupOf(g).fits(c, sequence));
  const chosen = groups.filter((g) => available.includes(g) && takes(g));
  const keyframed =
    chosen.some((g) => groupOf(g).props.some((p) => source.keys?.[p]?.length)) ?? false;

  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("input, button")?.focus();
  }, []);
  const toggle = (g: AttrGroup, on: boolean) => {
    const next = on ? [...new Set([...groups, g])] : groups.filter((x) => x !== g);
    setGroups(next);
    try {
      localStorage.setItem(PREF, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };
  const selectedCount = selected.filter((id) => id !== source.id).length;
  const sourceTrack = source.track;

  return (
    <div className="seq-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-h`}
        className="seq-dialog"
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
        }}
      >
        <h2 id={`${uid}-h`}>Paste attributes</h2>
        <p className="seq-subtle">From “{copied.name}”. Each clip takes only what suits it.</p>
        <fieldset className="seq-paste-groups">
          <legend>Settings</legend>
          {GROUPS.filter((g) => available.includes(g.id)).map((g) => (
            <label key={g.id} className={takes(g.id) ? "" : "unavailable"}>
              <input
                type="checkbox"
                checked={groups.includes(g.id)}
                disabled={!takes(g.id)}
                onChange={(e) => toggle(g.id, e.target.checked)}
              />
              <span>
                {g.label}
                {g.hint && <small> · {g.hint}</small>}
              </span>
            </label>
          ))}
          <div className="seq-actions">
            <button type="button" onClick={() => setGroups(available)}>
              All
            </button>
            <button type="button" onClick={() => setGroups([])}>
              None
            </button>
          </div>
        </fieldset>
        <fieldset className="seq-paste-targets">
          <legend>Paste to</legend>
          <label>
            <input
              type="radio"
              name={`${uid}-to`}
              checked={scope === "selected"}
              onChange={() => setScope("selected")}
            />
            Selected clip{selectedCount === 1 ? "" : "s"} ({selectedCount})
          </label>
          <label>
            <input
              type="radio"
              name={`${uid}-to`}
              checked={scope === "track"}
              onChange={() => setScope("track")}
            />
            Every other clip on {sourceTrack}
          </label>
          <label>
            <input
              type="radio"
              name={`${uid}-to`}
              checked={scope === "video"}
              onChange={() => setScope("video")}
            />
            Every video-track clip
          </label>
        </fieldset>
        <label className={`seq-paste-stretch ${keyframed ? "" : "unavailable"}`}>
          <input
            type="checkbox"
            checked={stretch}
            disabled={!keyframed}
            onChange={(e) => setStretch(e.target.checked)}
          />
          Stretch keyframes to each clip’s length
        </label>
        <div className="seq-actions seq-dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="seq-primary"
            disabled={!chosen.length || !ids.length}
            onClick={() => onPaste(ids, chosen, stretch)}
          >
            Paste to {ids.length} clip{ids.length === 1 ? "" : "s"}
          </button>
        </div>
        {!ids.length && (
          <p className="seq-subtle">
            {scope === "selected"
              ? "Select the clips to paste to: click one, or Ctrl/⌘/Shift-click several on the timeline."
              : "No other clips there."}
          </p>
        )}
      </div>
    </div>
  );
}
