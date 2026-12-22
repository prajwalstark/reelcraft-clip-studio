import {
  Fragment,
  memo,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { toast } from "sonner";
import {
  Captions,
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronDown,
  Clapperboard,
  Film,
  Flag,
  FolderOpen,
  Gauge,
  Info,
  MoveHorizontal,
  Palette,
  Redo2,
  Scissors,
  SlidersHorizontal,
  SlidersVertical,
  StickyNote,
  Trash2,
  Undo2,
  WandSparkles,
  ZoomIn,
} from "lucide-react";
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  type LayoutStorage,
} from "react-resizable-panels";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { GradeControls } from "@/components/reelforge/ColorGradePanel";
import { LookControls } from "@/components/reelforge/LooksPanel";
import { ScopesPanel } from "@/components/reelforge/ScopesPanel";
import {
  loadMedia,
  pruneMedia,
  rememberMedia,
  saveMedia,
  setRememberMedia,
} from "@/lib/media-vault";
import {
  type Sequence,
  dimensions,
  type Asset,
  type Item,
  type TrackId,
  fresh,
  parseSequence,
  totalFrames,
  end,
  addItem,
  patchItem,
  deleteItem,
  removeAsset,
  splitItem,
  changeFps,
  snapFrame,
  MAX_SECONDS,
  videoTrack,
  trackHeard,
  trackOf,
  assetOf,
  transitionFrames,
  addTitle,
} from "@/lib/sequence/model";
import {
  probe,
  download,
  exportFrame,
  exportGif,
  exportSequence,
  exportWav,
  type Files,
} from "@/lib/sequence/media";
import type { GifOptions } from "@/lib/sequence/gif";
import { WAV_FORMATS, validWavBits, type WavBits } from "@/lib/sequence/wav";
import {
  DEFAULT_ENHANCEMENT,
  ENHANCE_PRESETS,
  validEnhancement,
  type Enhancement,
} from "@/lib/sequence/enhancer";
import {
  EASES,
  type Ease,
  type Prop,
  adjacentKey,
  clearAnimation,
  isAnimated,
  keyAt,
  keyOffsets,
  valueAt,
  valuesPatch,
  withEase,
  withKey,
  withoutKey,
} from "@/lib/sequence/keyframes";
import { SequencePreview, type Transport } from "./SequencePreview";
import { TitleControls } from "./TitleControls";
import { CompositingControls } from "./CompositingControls";
import { AudioFxControls } from "./AudioFxControls";
import { TransitionControls } from "./TransitionControls";
import { transitionLabel } from "@/lib/sequence/transitions";
import { AutoCaptionPanel } from "./AutoCaptionPanel";
import { SmartCutPanel } from "./SmartCutPanel";
import { SequenceColourMatch } from "./SequenceColourMatch";
import { setMaskEditTarget, useMaskEditTarget } from "@/lib/reelforge/grading/mask-edit";
import { trackMask } from "@/lib/reelforge/grading/track-run";
import { sequenceToFcpXml } from "@/lib/sequence/fcpxml";
import { sequenceToOtio } from "@/lib/sequence/otio";
import { NotesPanel } from "./NotesPanel";
import { MarkersPanel } from "./MarkersPanel";
import { BrandKitPanel } from "./BrandKitPanel";
import { LoudnessPanel } from "./LoudnessPanel";
import { MixerPanel } from "./MixerPanel";
import {
  type BrandKit,
  brandPreset,
  brandTitle,
  kitFamily,
  loadKits,
  logoPlacement,
  useBrandKits,
} from "@/lib/sequence/brand";
import { DEFAULT_TITLE } from "@/lib/sequence/titles";
import { addNote, notesAt, sortNotes, timecode } from "@/lib/sequence/notes";
import {
  type Marker,
  addMarker,
  adjacentMarker,
  markerAt,
  markerColor,
  markerRange,
  sortMarkers,
} from "@/lib/sequence/markers";
import {
  type ShuttleKey,
  SHUTTLE_SLOW,
  adjacentEdit,
  nextShuttle,
  shuttleAudible,
  shuttleLabel,
} from "@/lib/sequence/shuttle";
import { PasteAttributesDialog } from "./PasteAttributesDialog";
import { EdlDialog } from "./EdlDialog";
import { GifDialog } from "./GifDialog";
import { type Copied, pasteAttributes, pasteSummary } from "@/lib/sequence/attributes";
import { readTitle } from "@/lib/sequence/titles";
import {
  TRIM_TOOLS,
  type EdgeMode,
  type Side,
  type TrimTool,
  edgeRange,
  extendTo,
  rippleTrimTo,
  slideItem,
  slideRange,
  slipItem,
  slipRange,
  trimEdge,
} from "@/lib/sequence/trim";
import {
  extractRange,
  insertEdit,
  liftRange,
  markClip,
  overwriteEdit,
  planEdit,
  setSequenceMarks,
  setSourceMarks,
  setTarget,
} from "@/lib/sequence/threepoint";
import "./sequence.css";
const STORAGE = "reelcraft-sequence-v1";
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
function Numeric({
  label,
  value,
  onChange,
  step = 1,
  min,
  max,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number | undefined;
  max?: number | undefined;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(Math.round(value * 1000) / 1000)), [value]);
  return (
    <label className="seq-field">
      {label}
      <input
        type="number"
        value={draft}
        step={step}
        min={min}
        max={max}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft.trim() && Number.isFinite(Number(draft))) onChange(Number(draft));
          setDraft(String(value));
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </label>
  );
}
/**
 * A numeric clip property that can be keyframed. Without keys it edits the clip's value; once
 * the property has keys, it shows the animated value at the playhead and edits set a key there.
 */
function Keyed({
  label,
  prop,
  clip,
  frame,
  unit = 100,
  min,
  max,
  onPatch,
  onSeek,
}: {
  label: string;
  prop: Prop;
  clip: Item;
  frame: number;
  /** Display multiplier (100 for percentages). */
  unit?: number;
  min?: number;
  max?: number;
  onPatch: (p: Partial<Item>) => void;
  onSeek: (frame: number) => void;
}) {
  const offset = frame - clip.start;
  const inside = offset >= 0 && offset < clip.frames;
  const at = Math.min(clip.frames - 1, Math.max(0, offset));
  const animated = isAnimated(clip, prop);
  const value = animated ? valueAt(clip.keys?.[prop], clip[prop] ?? 0, at) : (clip[prop] ?? 0);
  const here = inside ? keyAt(clip, prop, offset) : undefined;
  // Navigation only visits keys inside the clip; from outside it jumps to the nearest one.
  const prev = adjacentKey(clip, prop, offset, -1);
  const next = adjacentKey(clip, prop, offset, 1);
  const name = label.replace(/ \(.*\)$/, "");
  const outside = "Move the playhead over this clip to set a keyframe.";
  return (
    <div className={`seq-keyed ${animated ? "animated" : ""}`}>
      <Numeric
        label={label}
        value={Math.round(value * unit * 1000) / 1000}
        min={min}
        max={max}
        onChange={(v) => {
          if (!animated) return onPatch({ [prop]: v / unit });
          if (!inside) return void toast.error(outside);
          onPatch({ keys: withKey(clip, prop, offset, v / unit) });
        }}
      />
      <div className="seq-keyrow" role="group" aria-label={`${name} keyframes`}>
        <button
          type="button"
          aria-label={`Previous ${name} keyframe`}
          disabled={prev === undefined}
          onClick={() => prev !== undefined && onSeek(clip.start + prev)}
        >
          ◀
        </button>
        <button
          type="button"
          className="seq-diamond"
          aria-label={
            here ? `Remove ${name} keyframe at playhead` : `Add ${name} keyframe at playhead`
          }
          aria-pressed={!!here}
          title={inside ? undefined : outside}
          disabled={!inside}
          onClick={() =>
            onPatch({
              keys: here ? withoutKey(clip, prop, offset) : withKey(clip, prop, offset, value),
            })
          }
        >
          ◆
        </button>
        <button
          type="button"
          aria-label={`Next ${name} keyframe`}
          disabled={next === undefined}
          onClick={() => next !== undefined && onSeek(clip.start + next)}
        >
          ▶
        </button>
        {here && (
          <select
            aria-label={`${name} keyframe easing`}
            value={here.ease ?? "linear"}
            onChange={(e) =>
              onPatch({ keys: withEase(clip, prop, offset, e.target.value as Ease) })
            }
          >
            {EASES.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        )}
        {animated && (
          <button
            type="button"
            className="seq-keyclear"
            aria-label={`Stop animating ${name}`}
            title={`Remove all ${name} keyframes and keep the value at the playhead`}
            onClick={() => onPatch(clearAnimation(clip, prop, at))}
          >
            ✕
          </button>
        )}
      </div>
    </div>
  );
}
/** Keyboard control of the Source monitor's media. */
interface SourceTransport {
  speed: () => number;
  shuttle: (speed: number) => void;
  step: (frames: number) => void;
  toggle: () => void;
}
function Source({
  asset,
  file,
  active,
  fps,
  timeRef,
  shuttleRef,
  targets,
  disabled,
  onMark,
  onEdit,
  onTarget,
}: {
  active: boolean;
  asset: Asset | undefined;
  file: File | undefined;
  fps: number;
  /** Lets the studio read the source position (for the I / O keys). */
  timeRef: { current: () => number | null };
  /** Lets the studio shuttle and step the source from the keyboard while it has focus. */
  shuttleRef: { current: SourceTransport };
  targets: { video: TrackId; audio: TrackId };
  disabled: boolean;
  onMark: (which: "in" | "out" | "clear") => void;
  onEdit: (kind: "insert" | "overwrite") => void;
  onTarget: (track: TrackId) => void;
}) {
  const media = useRef<HTMLMediaElement | null>(null);
  useEffect(() => {
    if (!active) {
      cancelAnimationFrame(loop.current);
      media.current?.pause();
    }
  }, [active]);
  useEffect(() => {
    timeRef.current = () => (media.current ? media.current.currentTime : null);
  }, [timeRef]);
  // Shuttle: forward uses the element's playback rate (silent at ¼× and 8×); browsers can't
  // play media backward, so backward steps the picture each animation frame, silently.
  const speedRef = useRef(0),
    loop = useRef(0),
    mutedByShuttle = useRef(false);
  const [rate, setRate] = useState(0);
  const setSpeed = (v: number) => {
    speedRef.current = v;
    setRate(v);
  };
  const halt = () => {
    cancelAnimationFrame(loop.current);
    const el = media.current;
    if (el) {
      el.pause();
      el.playbackRate = 1;
      if (mutedByShuttle.current) el.muted = false;
    }
    mutedByShuttle.current = false;
    setSpeed(0);
  };
  const run = (v: number) => {
    const el = media.current;
    if (!el) return;
    cancelAnimationFrame(loop.current);
    if (v === 0) return halt();
    const silent = !shuttleAudible(v);
    if (silent && !el.muted) {
      el.muted = true;
      mutedByShuttle.current = true;
    } else if (!silent && mutedByShuttle.current) {
      el.muted = false;
      mutedByShuttle.current = false;
    }
    setSpeed(v);
    if (v > 0) {
      el.playbackRate = v;
      void el.play().catch(() => setSpeed(0));
      return;
    }
    el.pause();
    let last = performance.now();
    const step = (now: number) => {
      const t = el.currentTime + ((now - last) / 1000) * v;
      last = now;
      if (t <= 0) {
        el.currentTime = 0;
        halt();
        return;
      }
      el.currentTime = t;
      loop.current = requestAnimationFrame(step);
    };
    loop.current = requestAnimationFrame(step);
  };
  shuttleRef.current = {
    speed: () => speedRef.current,
    shuttle: (v) => run(v),
    step: (frames) => {
      const el = media.current;
      if (!el) return;
      halt();
      el.currentTime = Math.min(
        Math.max(0, el.currentTime + frames / fps),
        Number.isFinite(el.duration) ? el.duration : el.currentTime,
      );
    },
    toggle: () => (speedRef.current !== 0 || !media.current?.paused ? halt() : run(1)),
  };
  // Stop shuttling when the source changes or the studio is hidden.
  useEffect(() => () => cancelAnimationFrame(loop.current), []);
  // The media element's own controls seek a fraction of a second on ← / →; the studio steps
  // one frame instead, so keep the controls out of it (before they see the key).
  const keepArrows = (e: KeyboardEvent) => {
    if (
      (e.code === "ArrowLeft" || e.code === "ArrowRight") &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    )
      e.preventDefault();
  };
  const attach = (el: HTMLMediaElement | null) => {
    media.current?.removeEventListener("keydown", keepArrows, true);
    media.current = el;
    el?.addEventListener("keydown", keepArrows, true);
  };
  // The element's own controls (or reaching the end) take over from the shuttle.
  const onNativePlay = () => {
    if (speedRef.current < 0) {
      cancelAnimationFrame(loop.current);
      setSpeed(media.current?.playbackRate ?? 1);
    } else if (speedRef.current === 0) setSpeed(media.current?.playbackRate ?? 1);
  };
  const onNativePause = () => {
    if (speedRef.current > 0) {
      const el = media.current;
      if (el) el.playbackRate = 1;
      if (el && mutedByShuttle.current) el.muted = false;
      mutedByShuttle.current = false;
      setSpeed(0);
    }
  };
  const clock = (sec: number) => timecode(Math.round(sec * fps), fps);
  const marked = asset && (asset.markIn !== undefined || asset.markOut !== undefined);
  const range =
    asset && (asset.kind === "video" || asset.kind === "audio")
      ? [asset.markIn ?? 0, asset.markOut ?? asset.duration]
      : null;
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!file) {
      setUrl("");
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <div className="seq-source">
      <div className="seq-panel-heading">SOURCE</div>
      {asset && url ? (
        <>
          {asset.kind === "image" ? (
            <img src={url} alt={asset.name} />
          ) : asset.kind === "video" ? (
            <video
              ref={attach}
              key={url}
              src={url}
              controls
              preload="metadata"
              onPlay={onNativePlay}
              onPause={onNativePause}
            />
          ) : (
            <audio
              ref={attach}
              key={url}
              src={url}
              controls
              preload="metadata"
              onPlay={onNativePlay}
              onPause={onNativePause}
            />
          )}
          <p>{asset.name}</p>
          <small>
            {asset.kind === "image" ? "Still image" : `${asset.duration.toFixed(2)} s`}
            {asset.hasAudio ? " · audio included" : ""}
            {shuttleLabel(rate) && (
              <span
                className="seq-shuttle"
                role="status"
                aria-label={`Source shuttle ${shuttleLabel(rate)}`}
              >
                {shuttleLabel(rate)}
              </span>
            )}
          </small>
          {range && (
            <>
              <div
                className="seq-source-range"
                role="img"
                aria-label={`Marked ${clock(range[0]!)} to ${clock(range[1]!)}`}
              >
                <i
                  style={{
                    left: `${(range[0]! / asset.duration) * 100}%`,
                    width: `${((range[1]! - range[0]!) / asset.duration) * 100}%`,
                  }}
                />
              </div>
              <div className="seq-actions seq-source-marks" role="group" aria-label="Source marks">
                <button
                  type="button"
                  disabled={disabled}
                  title="Mark In at the source position (I)"
                  onClick={() => onMark("in")}
                >
                  Mark in
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  title="Mark Out at the source position (O)"
                  onClick={() => onMark("out")}
                >
                  Mark out
                </button>
                <button
                  type="button"
                  disabled={disabled || !marked}
                  title="Clear the source In and Out (Alt+X)"
                  onClick={() => onMark("clear")}
                >
                  Clear
                </button>
              </div>
              <small aria-live="polite">
                {marked
                  ? `In ${clock(range[0]!)} · Out ${clock(Math.max(range[0]!, range[1]! - 1 / fps))} · ${(range[1]! - range[0]!).toFixed(2)} s`
                  : "No marks: the whole source is used."}
              </small>
            </>
          )}
          <div className="seq-source-edit" role="group" aria-label="Three-point edit">
            <label>
              Video to
              <select
                aria-label="Video target track"
                value={targets.video}
                disabled={disabled}
                onChange={(e) => onTarget(e.target.value as TrackId)}
              >
                {(["V1", "V2", "V3"] as const).map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label>
              Audio to
              <select
                aria-label="Audio target track"
                value={targets.audio}
                disabled={disabled}
                onChange={(e) => onTarget(e.target.value as TrackId)}
              >
                {(["A1", "A2", "A3"] as const).map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={disabled}
              title="Insert at the timeline In (or playhead), moving later clips on unlocked tracks (,)"
              onClick={() => onEdit("insert")}
            >
              Insert
            </button>
            <button
              type="button"
              disabled={disabled}
              title="Overwrite at the timeline In (or playhead), replacing what's on the target track (.)"
              onClick={() => onEdit("overwrite")}
            >
              Overwrite
            </button>
          </div>
        </>
      ) : (
        <p className="seq-subtle">Select a media file to inspect it.</p>
      )}
    </div>
  );
}
const Waveform = memo(function Waveform({
  asset,
  item,
  fps,
}: {
  asset: Asset;
  item: Item;
  fps: number;
}) {
  if (!asset.peaks.length) return null;
  const count = 48;
  return (
    <svg
      className="seq-wave"
      viewBox={`0 0 ${count * 3} 24`}
      preserveAspectRatio="none"
      aria-label="Sampled audio waveform"
    >
      <title>Sampled audio waveform</title>
      {Array.from({ length: count }, (_, i) => {
        const time = item.sourceIn + ((i / count) * item.frames) / fps;
        const peak =
          asset.peaks[
            Math.min(
              asset.peaks.length - 1,
              Math.floor((time / asset.duration) * asset.peaks.length),
            )
          ] ?? 0;
        return (
          <rect
            key={i}
            x={i * 3}
            y={12 - peak * 11}
            width={2}
            height={Math.max(1, peak * 22)}
            rx={0.5}
          />
        );
      })}
    </svg>
  );
});
/** The side panels that open in the dock. */
type PanelId = "autocap" | "smartcut" | "brand" | "mixer" | "loudness" | "notes" | "markers";
/** What the workspace shows: on narrow screens, one of these at a time below the monitor. */
type View = "timeline" | "media" | "source" | "inspector" | "panel";

/** Narrow screens get tabs instead of side-by-side panes. */
const NARROW = "(max-width: 899px)";
function useMatches(query: string) {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia?.(query).matches,
  );
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const update = () => setMatches(m.matches);
    update();
    m.addEventListener?.("change", update);
    return () => m.removeEventListener?.("change", update);
  }, [query]);
  return matches;
}
/** Pane sizes are remembered in this browser (ignored if storage is unavailable). */
const layoutStorage: LayoutStorage = {
  getItem: (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* storage unavailable */
    }
  },
};

export default function SequenceStudio({ active = true }: { active?: boolean }) {
  const [sequence, setSequence] = useState<Sequence>(fresh),
    [files, setFiles] = useState<Files>(new Map()),
    [selected, setSelected] = useState(""),
    [source, setSource] = useState(""),
    [frame, setFrame] = useState(0);
  const [seekVersion, setSeekVersion] = useState(0);
  // The playhead for handlers that outlive a render (keyboard shortcuts).
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const seek = (next: number) => {
    setFrame(next);
    setSeekVersion((v) => v + 1);
  };
  const [undo, setUndo] = useState<Sequence[]>([]),
    [redo, setRedo] = useState<Sequence[]>([]),
    [busy, setBusy] = useState(""),
    [ready, setReady] = useState(false),
    [zoom, setZoom] = useState(40),
    [resolution, setResolution] = useState<720 | 1080 | 2160>(2160),
    [wavBits, setWavBits] = useState<WavBits>(24),
    [tool, setTool] = useState<TrimTool>("select"),
    [trimHud, setTrimHud] = useState<{ text: string; x: number; y: number } | null>(null),
    [storageError, setStorageError] = useState(""),
    [restoring, setRestoring] = useState(0),
    [keepMedia, setKeepMediaState] = useState(true);
  const seqRef = useRef(sequence);
  seqRef.current = sequence;
  const importInput = useRef<HTMLInputElement>(null),
    openInput = useRef<HTMLInputElement>(null),
    relinkInput = useRef<HTMLInputElement>(null),
    relinkId = useRef(""),
    operation = useRef<AbortController | null>(null);
  useEffect(() => {
    let restored: Sequence | null = null;
    try {
      const saved = localStorage.getItem(STORAGE);
      if (saved) setSequence((restored = parseSequence(JSON.parse(saved))));
    } catch {
      setStorageError(
        "Saved sequence could not be restored. Open a saved .reelseq.json file to recover it.",
      );
    }
    setKeepMediaState(rememberMedia());
    setReady(true);
    // Bring back media kept in this browser, then drop copies no longer referenced.
    void restoreMedia(restored?.assets ?? []).then(() =>
      pruneMedia("seq:", new Set((restored?.assets ?? []).map((a) => `seq:${a.id}`))),
    );
    return () => operation.current?.abort();
  }, []);
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(STORAGE, JSON.stringify(sequence));
    } catch {
      setStorageError("Autosave unavailable. Use Save project to keep your edit.");
    }
  }, [sequence, ready]);
  useEffect(() => {
    setFrame((f) => Math.min(f, Math.max(0, totalFrames(sequence) - 1)));
  }, [sequence]);
  // Rapid edits to the same control (e.g. dragging a colour wheel) share one undo step.
  const lastCommit = useRef({ key: "", at: 0 });
  /** Apply an edit (undoable). Returns whether anything changed; errors are shown as a toast. */
  const commit = (fn: (s: Sequence) => Sequence, key?: string): boolean => {
    try {
      const old = seqRef.current,
        next = fn(old);
      if (next === old) return false;
      const now = Date.now();
      // A monitor drag ("drag:…" keys are unique per gesture) is one step however long it takes.
      const merge =
        !!key &&
        key === lastCommit.current.key &&
        (key.startsWith("drag:") || now - lastCommit.current.at < 600);
      lastCommit.current = { key: key ?? "", at: now };
      if (!merge) setUndo((h) => [...h.slice(-49), old]);
      setRedo([]);
      seqRef.current = next;
      setSequence(next);
      return true;
    } catch (e) {
      toast.error(errorText(e));
      return false;
    }
  };
  /** Restore files for `assets` from this browser's storage (matching name, size and date). */
  const restoreMedia = async (assets: Asset[]) => {
    if (!assets.length) return;
    setRestoring(assets.length);
    try {
      const found = new Map<string, File>();
      for (const a of assets) {
        const f = await loadMedia(`seq:${a.id}`, a);
        if (f) found.set(a.id, f);
      }
      if (found.size) setFiles((old) => new Map([...found, ...old]));
    } finally {
      setRestoring(0);
    }
  };
  /** Keep a local copy of an imported/relinked file; warn once if the browser won't take it. */
  const warnedKeep = useRef(false);
  const keepFile = async (id: string, file: File) => {
    const r = await saveMedia(`seq:${id}`, file);
    if (!r.ok && r.reason !== "off" && !warnedKeep.current) {
      warnedKeep.current = true;
      toast.warning(`${file.name}: ${r.message} It will need relinking after a refresh.`);
    }
  };
  const enhancement = sequence.enhancement ?? DEFAULT_ENHANCEMENT;
  const updateEnhancement = (patch: Partial<Enhancement>) =>
    commit((s) => {
      const next = { ...(s.enhancement ?? DEFAULT_ENHANCEMENT), ...patch };
      if (!validEnhancement(next))
        throw new Error("Enhancement value is outside the supported range.");
      return { ...s, enhancement: next };
    });
  const outputSize = dimensions(sequence, resolution);
  const maskEditing = useMaskEditTarget();
  const clip = sequence.items.find((c) => c.id === selected),
    sourceAsset = sequence.assets.find((a) => a.id === source);
  const patch = (p: Partial<Item>) => {
    if (clip) commit((s) => patchItem(s, clip.id, p));
  };
  const titleText = useRef<HTMLTextAreaElement>(null);
  // One side panel at a time (shown in the dock beside the inspector).
  const [panel, setPanel] = useState<PanelId | null>(null);
  const autocap = panel === "autocap",
    smartcut = panel === "smartcut",
    notesOpen = panel === "notes",
    brandOpen = panel === "brand",
    loudOpen = panel === "loudness",
    mixerOpen = panel === "mixer",
    markersOpen = panel === "markers";
  /** Open a panel, or close it if it's the one open. */
  const togglePanel = (id: PanelId) => setPanel((p) => (p === id ? null : id));
  const [edlOpen, setEdlOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  /** The dialog chosen in the More exports menu, opened once the menu closes. */
  const dialogFromMenu = useRef<"edl" | "gif" | null>(null);
  // Layout: resizable panes on wide screens, tabs on narrow ones.
  const compact = useMatches(NARROW);
  const [view, setView] = useState<View>("timeline");
  // An opened panel comes to the front; closing it goes back to the inspector (or timeline).
  useEffect(() => {
    if (panel) setView("panel");
    else setView((v) => (v === "panel" ? (compact ? "timeline" : "inspector") : v));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel]);
  const dockShowsPanel = !!panel && view === "panel";
  const mainLayout = useDefaultLayout({ id: "reelcraft.seq-layout.main", storage: layoutStorage });
  const upperLayout = useDefaultLayout({
    id: "reelcraft.seq-layout.upper",
    storage: layoutStorage,
  });
  const leftLayout = useDefaultLayout({ id: "reelcraft.seq-layout.left", storage: layoutStorage });
  // Brand kits live in this browser; load them (and register their fonts) once.
  useEffect(() => void loadKits(), []);
  const kits = useBrandKits();
  const projectKit = kits.find((k) => k.id === sequence.brandKitId);
  /** Restyle every title and caption (on unlocked tracks) with `kit`. */
  const applyKit = (kit: BrandKit) => {
    let n = 0;
    commit((s) => ({
      ...s,
      items: s.items.map((c) => {
        if (!c.title || trackOf(s, c.track).locked) return c;
        n++;
        return { ...c, title: brandTitle(c.title, kit) };
      }),
    }));
    toast.success(`Restyled ${n} title${n === 1 ? "" : "s"} with “${kit.name}”.`);
  };
  /** Put the kit's logo on the video: on the highest free video track, for the whole sequence. */
  const addLogo = (kit: BrandKit) =>
    void run("Adding logo…", async (signal) => {
      if (!kit.logo) return;
      const file = new File([kit.logo.blob], kit.logo.name, {
        type: kit.logo.blob.type,
        lastModified: 0,
      });
      const a = await probe(file, signal);
      setFiles((old) => new Map(old).set(a.id, file));
      void keepFile(a.id, file);
      commit((s) => {
        const total = Math.max(1, totalFrames(s));
        const free = (["V3", "V2", "V1"] as const).find(
          (t) => !trackOf(s, t).locked && !s.items.some((c) => c.track === t),
        );
        const track = free ?? (["V3", "V2", "V1"] as const).find((t) => !trackOf(s, t).locked);
        if (!track) throw new Error("Unlock a video track to add the logo.");
        const withAsset = { ...s, assets: [...s.assets, a] };
        const placed = addItem(withAsset, a.id, track, 0);
        const item = placed.items.at(-1)!;
        const at = logoPlacement(kit, dimensions(s, 1080), a);
        return patchItem(placed, item.id, {
          frames: total,
          x: at.x,
          y: at.y,
          scale: at.scale,
          opacity: kit.logoOpacity,
        });
      });
      toast.success(`Added the ${kit.name} logo for the whole sequence.`, {
        description: "It's an ordinary clip: move, resize or trim it like any other.",
      });
    });
  const [focusNote, setFocusNote] = useState<string | null>(null);
  /** Pin a note at the playhead, open the notes panel and put the cursor in it. */
  const newNote = () => {
    let added = "";
    const ok = commit((s) => {
      const r = addNote(s.notes, frameRef.current);
      added = r.note.id;
      return { ...s, notes: r.notes };
    });
    if (!ok) return;
    setPanel("notes");
    setFocusNote(added);
  };
  const openNote = (noteId: string) => {
    setPanel("notes");
    setFocusNote(noteId);
  };
  const [focusMarker, setFocusMarker] = useState<string | null>(null);
  /** Show the markers panel (closing the others), optionally with the cursor in one's name. */
  const openMarkers = (markerId: string | null) => {
    setPanel("markers");
    setFocusMarker(markerId);
  };
  /**
   * Add a marker at the playhead, or edit the one already there. From the M key (`quiet`) focus
   * stays put, so M can be tapped again (e.g. to the beat during playback); a button puts the
   * cursor in the new marker's name.
   */
  const newMarker = (opts: { from?: number; duration?: number; quiet?: boolean } = {}) => {
    const at = opts.from ?? frameRef.current;
    const existing = opts.duration ? undefined : markerAt(seqRef.current.markers, at);
    if (existing) {
      openMarkers(existing.id);
      return;
    }
    let added: Marker | undefined;
    const ok = commit((s) => {
      const r = addMarker(s.markers, at, MAX_SECONDS * s.fps, { duration: opts.duration });
      added = r.marker;
      return { ...s, markers: r.markers };
    });
    if (!ok || !added) return;
    const m = added;
    if (!opts.quiet) openMarkers(m.id);
    else
      toast.success(`${m.name} at ${timecode(m.frame, seqRef.current.fps)}.`, {
        id: "marker-added",
        action: { label: "Edit", onClick: () => openMarkers(m.id) },
      });
  };
  /** A range marker over the timeline In to Out. */
  const markerFromMarks = () => {
    const s = seqRef.current;
    if (s.markIn === undefined || s.markOut === undefined) {
      toast.message("Mark an In and an Out on the timeline first.");
      return;
    }
    newMarker({ from: s.markIn, duration: s.markOut - s.markIn + 1 });
  };
  /** Shift+M / Alt+M: jump to the next or previous marker. */
  const jumpMarker = (dir: -1 | 1) => {
    const m = adjacentMarker(seqRef.current.markers, frameRef.current, dir);
    if (m) seek(m.frame);
    else
      toast.message(
        seqRef.current.markers?.length
          ? `No marker ${dir < 0 ? "before" : "after"} the playhead.`
          : "No markers yet. Press M to add one.",
      );
  };
  /** Set the timeline In/Out to a range marker, ready for Lift, Extract or a three-point edit. */
  const markMarkerRange = (m: Marker) => {
    const r = markerRange(m);
    if (!r) return;
    if (commit((s) => setSequenceMarks(s, r)))
      toast.success(
        `Timeline In and Out set to ${m.name || "the marker"} (${timecode(r.markIn, sequence.fps)}–${timecode(r.markOut, sequence.fps)}).`,
      );
  };
  /** Smart cut's proposed cuts, drawn over the clip on the timeline while reviewing. */
  const [cutPreview, setCutPreview] = useState<{
    itemId: string;
    ranges: [number, number][];
  } | null>(null);
  // Extra clips selected with Ctrl/⌘/Shift-click (paste targets); `selected` stays the one
  // the inspector shows.
  const [also, setAlso] = useState<string[]>([]);
  const selection = [selected, ...also].filter(
    (id, i, all) => id && all.indexOf(id) === i && sequence.items.some((c) => c.id === id),
  );
  const pick = (c: Item, add: boolean) => {
    if (add && selected && selected !== c.id) {
      setAlso((a) => (a.includes(c.id) ? a.filter((x) => x !== c.id) : [...a, c.id]));
      return;
    }
    setSelected(c.id);
    setAlso([]);
    setSource(c.assetId);
  };
  const [copied, setCopied] = useState<Copied | null>(null);
  const [pasting, setPasting] = useState(false);
  const copyAttributes = (c: Item) => {
    setCopied({
      item: structuredClone(c),
      name: assetOf(seqRef.current, c).name,
      fps: seqRef.current.fps,
    });
    toast.success(`Copied the attributes of “${assetOf(seqRef.current, c).name}”.`, {
      description: "Select other clips, then Paste attributes (Ctrl/⌘+Alt+V).",
    });
  };
  // Three-point editing: source marks come from the Source monitor's position, timeline marks
  // from the playhead.
  const sourceTime = useRef<() => number | null>(() => null);
  // Keyboard transport for the program and Source monitors (J/K/L, Space, arrows).
  const transport = useRef<Transport>({ shuttle: () => {}, speed: () => 0 });
  const sourceShuttle = useRef<SourceTransport>({
    speed: () => 0,
    shuttle: () => {},
    step: () => {},
    toggle: () => {},
  });
  const markSource = (which: "in" | "out") => {
    const a = sourceAsset;
    if (!a) {
      toast.message("Choose a source in the media bin first.");
      return;
    }
    if (a.kind === "image") {
      toast.message("Stills have no In and Out: their length comes from the timeline marks.");
      return;
    }
    const t = sourceTime.current();
    if (t === null) {
      toast.message("Relink the source to mark it.");
      return;
    }
    commit((s) =>
      setSourceMarks(
        s,
        a.id,
        which === "in" ? { markIn: t } : { markOut: Math.min(a.duration, t + 1 / s.fps) }, // the frame showing is included
      ),
    );
  };
  const markTimeline = (which: "in" | "out") =>
    commit((s) => setSequenceMarks(s, which === "in" ? { markIn: frame } : { markOut: frame }));
  const clearMarks = (inSource: boolean) =>
    commit((s) =>
      inSource && sourceAsset
        ? setSourceMarks(s, sourceAsset.id, { markIn: null, markOut: null })
        : setSequenceMarks(s, { markIn: null, markOut: null }),
    );
  const threePoint = (kind: "insert" | "overwrite") => {
    const a = sourceAsset;
    if (!a) {
      toast.error("Choose a source in the media bin first.");
      return;
    }
    let plan: ReturnType<typeof planEdit> | undefined;
    const changed = commit((s) => {
      plan = planEdit(s, a.id, frame);
      const next = kind === "insert" ? insertEdit(s, plan) : overwriteEdit(s, plan);
      return setSequenceMarks(next, { markIn: null, markOut: null });
    });
    if (!changed || !plan) return;
    const added = seqRef.current.items.at(-1);
    if (added) {
      setSelected(added.id);
      setAlso([]);
    }
    seek(plan.start + plan.frames);
    toast.success(
      `${kind === "insert" ? "Inserted" : "Overwrote with"} ${(plan.frames / sequence.fps).toFixed(2)} s of ${a.name} on ${plan.track} at ${timecode(plan.start, sequence.fps)}.`,
      plan.notes.length
        ? { description: plan.notes.map((n) => n[0]!.toUpperCase() + n.slice(1)).join(". ") + "." }
        : undefined,
    );
  };
  const liftOrExtract = (extract: boolean) => {
    if (
      commit((s) => (extract ? extractRange(s) : liftRange(s))) &&
      extract &&
      sequence.markIn !== undefined
    )
      seek(sequence.markIn);
  };
  /** Q / W ripple-trim the selected clip's start / end to the playhead; E extends to it. */
  const trimToPlayhead = (c: Item, which: "q" | "w" | "e") => {
    const changed = commit((s) =>
      which === "e"
        ? extendTo(s, c.id, frame)
        : rippleTrimTo(s, c.id, which === "q" ? "in" : "out", frame),
    );
    // After Q the picture that was at the playhead now starts the clip: follow it.
    if (changed && which === "q") seek(c.start);
  };
  // A trim, roll, slip or slide drag: computed from the sequence as it was when the drag
  // started, so it's one undo step and moving back to where it started undoes it.
  const gesture = useRef<{
    item: string;
    kind: EdgeMode | "slip" | "slide";
    side?: Side | undefined;
    base: Sequence;
    x0: number;
    frame0: number;
    pointer: number;
    key: string;
  } | null>(null);
  const startTrim = (
    e: ReactPointerEvent<HTMLElement>,
    c: Item,
    kind: EdgeMode | "slip" | "slide",
    side?: Side,
  ) => {
    if (busy || e.button !== 0 || trackOf(sequence, c.track).locked) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    pick(c, false);
    gesture.current = {
      item: c.id,
      kind,
      side,
      base: seqRef.current,
      x0: e.clientX,
      frame0: frame,
      pointer: e.pointerId,
      key: `drag:trim:${crypto.randomUUID()}`,
    };
  };
  const moveTrim = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointer) return;
    const base = g.base,
      fps = base.fps,
      c = base.items.find((x) => x.id === g.item);
    if (!c) return;
    let d = Math.round(((e.clientX - g.x0) / zoom) * fps);
    // Snap the moving edge (both edges for a slide) to the playhead and other edit points;
    // Alt turns snapping off.
    if (g.kind !== "slip" && !e.altKey) {
      const edges = g.kind === "slide" ? [c.start, end(c)] : [g.side === "in" ? c.start : end(c)];
      const points = [
        0,
        g.frame0,
        ...base.items.filter((x) => x.id !== c.id).flatMap((x) => [x.start, end(x)]),
        ...(base.markers ?? []).flatMap((m) => [m.frame, m.frame + (m.duration ?? 0)]),
      ];
      const tolerance = Math.max(1, Math.round((6 / zoom) * fps));
      let best: number | null = null;
      for (const edge of edges)
        for (const p of points) {
          const to = p - edge;
          if (
            Math.abs(to - d) <= tolerance &&
            (best === null || Math.abs(to - d) < Math.abs(best - d))
          )
            best = to;
        }
      if (best !== null) d = best;
    }
    const range =
      g.kind === "slip"
        ? slipRange(base, c.id)
        : g.kind === "slide"
          ? slideRange(base, c.id)
          : edgeRange(base, c.id, g.side!, g.kind);
    const limited = d < range.lo || d > range.hi;
    d = Math.min(range.hi, Math.max(range.lo, d));
    const next =
      g.kind === "slip"
        ? slipItem(base, c.id, d)
        : g.kind === "slide"
          ? slideItem(base, c.id, d)
          : trimEdge(base, c.id, g.side!, d, g.kind);
    commit(() => next, g.key);
    const after = next.items.find((x) => x.id === c.id) ?? c;
    const tc = (f: number) => timecode(f, fps),
      src = (x: Item, offset: number) => tc(Math.round(x.sourceIn * fps) + offset);
    const label = g.kind === "trim" ? "Trim" : g.kind[0]!.toUpperCase() + g.kind.slice(1);
    const detail =
      g.kind === "slip"
        ? `In ${src(after, 0)} · Out ${src(after, after.frames - 1)}`
        : g.kind === "slide"
          ? `Starts ${tc(after.start)}`
          : g.kind === "roll" && (g.side === "in" ? after.start !== c.start : end(after) !== end(c))
            ? `Edit at ${tc(g.side === "in" ? after.start : end(after))}`
            : g.side === "in"
              ? `In ${src(after, 0)} · ${after.frames} frames`
              : `Out ${src(after, after.frames - 1)} · ${after.frames} frames`;
    setTrimHud({
      text: `${label} ${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(d)} f · ${detail}${limited ? " · limit" : ""}`,
      x: e.clientX,
      y: e.clientY,
    });
    // Show the frame at the edit in the program monitor while dragging.
    const show =
      g.kind === "slip" || g.kind === "slide" || g.side === "in"
        ? after.start
        : g.kind === "roll"
          ? end(after)
          : end(after) - 1;
    setFrame(Math.max(0, show));
  };
  const endTrim = (e: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || e.pointerId !== g.pointer) return;
    gesture.current = null;
    setTrimHud(null);
    seek(g.frame0);
  };
  // Ctrl/⌘+C copies the selected clip's attributes; Ctrl/⌘+Alt+V opens Paste attributes.
  // Ignored while typing in a field, so normal copy/paste of text still works.
  const keyRef = useRef({
    copy: () => {},
    paste: () => {},
    note: () => {},
    tool: (_: TrimTool) => {},
    trimTo: (_: "q" | "w" | "e") => {},
    mark: (_which: "in" | "out", _inSource: boolean) => {},
    markClip: () => {},
    clearMarks: (_inSource: boolean) => {},
    edit: (_: "insert" | "overwrite" | "lift" | "extract") => {},
    marker: () => {},
    jumpMarker: (_: -1 | 1) => {},
    shuttle: (_key: ShuttleKey, _inSource: boolean) => {},
    slow: (_speed: number, _inSource: boolean) => {},
    step: (_frames: number, _inSource: boolean) => {},
    toggle: () => {},
    go: (_to: "start" | "end" | "prev-edit" | "next-edit") => {},
  });
  keyRef.current = {
    copy: () => clip && copyAttributes(clip),
    paste: () => copied && setPasting(true),
    note: newNote,
    tool: setTool,
    trimTo: (which) => {
      if (busy) return;
      if (!clip) {
        toast.message("Select a clip first.");
        return;
      }
      trimToPlayhead(clip, which);
    },
    mark: (which, inSource) => {
      if (busy) return;
      if (inSource) markSource(which);
      else markTimeline(which);
    },
    markClip: () => {
      if (busy) return;
      if (!clip) toast.message("Select a clip first.");
      else commit((s) => markClip(s, clip.id));
    },
    clearMarks: (inSource) => !busy && clearMarks(inSource),
    edit: (kind) => {
      if (busy) return;
      if (kind === "lift" || kind === "extract") liftOrExtract(kind === "extract");
      else threePoint(kind);
    },
    marker: () => !busy && newMarker({ quiet: true }),
    jumpMarker: (dir) => !busy && jumpMarker(dir),
    shuttle: (key, inSource) => {
      if (busy) return;
      const t = inSource ? sourceShuttle.current : transport.current;
      t.shuttle(nextShuttle(t.speed(), key));
    },
    slow: (speed, inSource) => {
      if (busy) return;
      (inSource ? sourceShuttle.current : transport.current).shuttle(speed);
    },
    step: (frames, inSource) => {
      if (busy) return;
      if (inSource) sourceShuttle.current.step(frames);
      else {
        const last = Math.max(0, totalFrames(seqRef.current) - 1);
        seek(Math.min(last, Math.max(0, frameRef.current + frames)));
      }
    },
    toggle: () => {
      if (busy) return;
      transport.current.shuttle(transport.current.speed() ? 0 : 1);
    },
    go: (to) => {
      if (busy) return;
      const s = seqRef.current,
        last = Math.max(0, totalFrames(s) - 1);
      if (to === "start") seek(0);
      else if (to === "end") seek(last);
      else {
        const f = adjacentEdit(s, frameRef.current, to === "prev-edit" ? -1 : 1);
        if (f !== undefined) seek(f);
      }
    },
  };
  useEffect(() => {
    if (!active) return;
    const held = new Set<string>();
    let slowTimer = 0,
      slowKey: string | null = null,
      slowInSource = false;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // Typing in a field keeps its keys; sliders, checkboxes and buttons don't need letters.
      const field = t?.closest("input, textarea, select, [contenteditable='true']");
      if (
        field &&
        !(
          field instanceof HTMLInputElement &&
          ["range", "checkbox", "radio", "button", "color", "file"].includes(field.type)
        )
      )
        return;
      // Menus and dialogs keep their keys (arrows, letters for type-ahead, Escape).
      if (t?.closest("[role='menu'], [role='dialog']")) return;
      const inSource = !!t?.closest(".seq-source");
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      // J / K / L shuttle. Holding K, a tap of J or L steps one frame and holding it plays at
      // ¼ speed. Key repeats are ignored, so holding L doesn't keep doubling the speed.
      const shuttleKey =
        e.code === "KeyJ" ? "j" : e.code === "KeyK" ? "k" : e.code === "KeyL" ? "l" : null;
      if (plain && !e.shiftKey && shuttleKey) {
        e.preventDefault();
        if (e.repeat) return;
        held.add(e.code);
        if (shuttleKey !== "k" && held.has("KeyK")) {
          const dir = shuttleKey === "l" ? 1 : -1;
          keyRef.current.step(dir, inSource);
          window.clearTimeout(slowTimer);
          slowTimer = window.setTimeout(() => {
            if (held.has("KeyK") && held.has(e.code)) {
              slowKey = e.code;
              slowInSource = inSource;
              keyRef.current.slow(dir * SHUTTLE_SLOW, inSource);
            }
          }, 300);
          return;
        }
        keyRef.current.shuttle(shuttleKey, inSource);
        return;
      }
      // Space plays and pauses the program, from the playhead slider too (buttons, checkboxes and
      // the Source media keep their own Space).
      if (
        e.code === "Space" &&
        plain &&
        !e.shiftKey &&
        !inSource &&
        !t?.closest("button, a, summary, [role='button']") &&
        !(t instanceof HTMLInputElement && t.type !== "range")
      ) {
        e.preventDefault();
        if (!e.repeat) keyRef.current.toggle();
        return;
      }
      // Arrows step frames (Shift: a second), up / down jump between edit points, Home / End go
      // to the ends. Form controls keep their own arrows.
      const arrows =
        e.code === "ArrowLeft" || e.code === "ArrowRight"
          ? "step"
          : e.code === "ArrowUp" || e.code === "ArrowDown" || e.code === "Home" || e.code === "End"
            ? "go"
            : null;
      if (arrows && plain && !t?.closest("input, select, textarea, [role='slider']")) {
        if (arrows === "step") {
          e.preventDefault();
          keyRef.current.step(
            (e.code === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? seqRef.current.fps : 1),
            inSource,
          );
          return;
        }
        if (!inSource && !e.shiftKey) {
          e.preventDefault();
          keyRef.current.go(
            e.code === "Home"
              ? "start"
              : e.code === "End"
                ? "end"
                : e.code === "ArrowUp"
                  ? "prev-edit"
                  : "next-edit",
          );
          return;
        }
      }
      // Timeline tools (V, B, R, Y, U) and trims to the playhead (Q, W, E).
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        const pick = TRIM_TOOLS.find((x) => e.code === `Key${x.key}`);
        if (pick) {
          e.preventDefault();
          keyRef.current.tool(pick.id);
          return;
        }
        if (e.code === "KeyQ" || e.code === "KeyW" || e.code === "KeyE") {
          e.preventDefault();
          keyRef.current.trimTo(e.code === "KeyQ" ? "q" : e.code === "KeyW" ? "w" : "e");
          return;
        }
        // I / O mark the Source monitor when it has focus, otherwise the timeline.
        if (e.code === "KeyI" || e.code === "KeyO") {
          e.preventDefault();
          keyRef.current.mark(e.code === "KeyI" ? "in" : "out", inSource);
          return;
        }
        const edits: Record<string, "insert" | "overwrite" | "lift" | "extract"> = {
          Comma: "insert",
          Period: "overwrite",
          Semicolon: "lift",
          Quote: "extract",
        };
        if (edits[e.code]) {
          e.preventDefault();
          keyRef.current.edit(edits[e.code]!);
          return;
        }
        if (e.code === "KeyX") {
          e.preventDefault();
          keyRef.current.markClip();
          return;
        }
      }
      if (e.code === "KeyX" && e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        keyRef.current.clearMarks(!!t?.closest(".seq-source"));
        return;
      }
      // M adds a marker at the playhead (or edits the one there); Shift+M / Alt+M jump to the
      // next / previous marker.
      if (e.code === "KeyM" && !e.ctrlKey && !e.metaKey) {
        if (e.shiftKey && e.altKey) return;
        e.preventDefault();
        if (e.shiftKey) keyRef.current.jumpMarker(1);
        else if (e.altKey) keyRef.current.jumpMarker(-1);
        else keyRef.current.marker();
        return;
      }
      // N pins a note at the playhead.
      if (e.code === "KeyN" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        keyRef.current.note();
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.code === "KeyC" && !e.altKey && !e.shiftKey && !window.getSelection()?.toString()) {
        keyRef.current.copy();
      } else if (e.code === "KeyV" && e.altKey) {
        e.preventDefault();
        keyRef.current.paste();
      }
    };
    // Keys held down, for K + J / L; letting go ends the ¼-speed play they started.
    const onKeyUp = (e: KeyboardEvent) => {
      held.delete(e.code);
      if (slowKey && (e.code === "KeyK" || e.code === slowKey)) {
        keyRef.current.slow(0, slowInSource);
        slowKey = null;
      }
    };
    const onBlur = () => {
      held.clear();
      window.clearTimeout(slowTimer);
      if (slowKey) keyRef.current.slow(0, slowInSource);
      slowKey = null;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.clearTimeout(slowTimer);
    };
  }, [active]);
  /** Give every auto-caption the look, placement and animation of caption `from`. */
  const restyleCaptions = (from: Item) =>
    commit((s) => {
      let n = 0;
      const next = {
        ...s,
        items: s.items.map((c) => {
          if (!c.title?.caption || c.id === from.id || trackOf(s, c.track).locked) return c;
          const title = readTitle({
            ...from.title,
            text: c.title.text,
            wordTimes: c.title.wordTimes,
            caption: true,
          });
          if (!title) return c;
          n++;
          return { ...c, title, x: from.x, y: from.y, scale: from.scale };
        }),
      };
      toast.success(n ? `Restyled ${n} other captions.` : "No other captions to restyle.");
      return n ? next : s;
    });
  /** Add a title at the playhead, select it and put the cursor in its text. */
  const newTitle = () => {
    let added = "";
    commit((s) => {
      // New titles take the project's brand kit, if it has one.
      const next = addTitle(
        s,
        frame,
        projectKit ? { title: brandTitle({ ...DEFAULT_TITLE }, projectKit) } : {},
      );
      added = next.items.at(-1)!.id;
      return next;
    });
    if (!added) return;
    setSelected(added);
    setSource("");
    requestAnimationFrame(() => titleText.current?.select());
  };
  const missing = sequence.assets.filter((a) => !files.has(a.id)).length;
  const run = async (label: string, work: (signal: AbortSignal) => Promise<void>) => {
    if (operation.current) return;
    const c = new AbortController();
    operation.current = c;
    setBusy(label);
    try {
      await work(c.signal);
    } catch (e) {
      if (!c.signal.aborted) toast.error(errorText(e));
    } finally {
      if (operation.current === c) {
        operation.current = null;
        setBusy("");
      }
    }
  };
  const importFiles = (list: File[]) =>
    void run("Inspecting media…", async (signal) => {
      for (const file of list) {
        signal.throwIfAborted();
        if (seqRef.current.assets.length >= 50)
          throw new Error("Limit: 50 source files per sequence.");
        setBusy(`Inspecting ${file.name}…`);
        try {
          const a = await probe(file, signal);
          signal.throwIfAborted();
          setFiles((old) => new Map(old).set(a.id, file));
          commit((s) => ({ ...s, assets: [...s.assets, a] }));
          void keepFile(a.id, file);
          setSource(a.id);
        } catch (e) {
          if (signal.aborted) throw e;
          toast.error(`${file.name}: ${errorText(e)}`);
        }
      }
    });
  const relink = (file: File) =>
    void run("Checking replacement media…", async (signal) => {
      const asset = seqRef.current.assets.find((a) => a.id === relinkId.current);
      if (!asset) return;
      if (
        file.name !== asset.name ||
        file.size !== asset.size ||
        file.lastModified !== asset.lastModified
      )
        throw new Error("Choose the original file (matching name, size and modified date).");
      const checked = await probe(file, signal);
      if (
        checked.kind !== asset.kind ||
        Math.abs(checked.duration - asset.duration) > 0.05 ||
        checked.width !== asset.width ||
        checked.height !== asset.height ||
        checked.hasAudio !== asset.hasAudio
      )
        throw new Error("Media does not match the saved source.");
      signal.throwIfAborted();
      setFiles((old) => new Map(old).set(asset.id, file));
      void keepFile(asset.id, file);
      toast.success(`Relinked ${asset.name}`);
    });
  const drop = (e: DragEvent<HTMLDivElement>, track: TrackId) => {
    e.preventDefault();
    if (busy) return;
    try {
      const data = JSON.parse(e.dataTransfer.getData("application/x-reelcraft"));
      const position =
        ((e.clientX - e.currentTarget.getBoundingClientRect().left) / zoom) * sequence.fps;
      if (data.item) {
        const c = sequence.items.find((c) => c.id === data.item);
        if (c)
          commit((s) =>
            patchItem(s, c.id, {
              track,
              start: snapFrame(s, position - (Number(data.offset) || 0), c.id),
            }),
          );
      } else if (data.asset)
        commit((s) => addItem(s, String(data.asset), track, snapFrame(s, position)));
    } catch {
      toast.error("Drag a media file from the bin or a clip from the timeline.");
    }
  };
  const timelineSeconds = Math.max(30, Math.ceil(totalFrames(sequence) / sequence.fps) + 5),
    width = timelineSeconds * zoom;
  // The inspector and side panels (a rail beside the dock), plus on narrow screens the
  // timeline, media and source: one list for both layouts.
  const showPanel = (id: PanelId) => {
    if (panel === id && view === "panel") setPanel(null);
    else {
      setPanel(id);
      setView("panel");
    }
  };
  const undone = sequence.notes?.filter((n) => !n.done).length ?? 0;
  const solo = sequence.tracks.some((t) => t.solo);
  const gain = sequence.outputGain
    ? `${sequence.outputGain > 0 ? "+" : ""}${sequence.outputGain.toFixed(1)} dB`
    : "";
  const icon = { "aria-hidden": true, size: 16 } as const;
  const views: {
    id: View | PanelId;
    name: string;
    label: string;
    title: string;
    icon: ReactNode;
    badge?: string | undefined;
    panel: boolean;
    active: boolean;
    onClick: () => void;
  }[] = [
    ...(compact
      ? ([
          ["timeline", "Timeline", "The timeline and its tools", <Film key="i" {...icon} />],
          [
            "media",
            "Media",
            "Media bin: import files and add them to the timeline",
            <FolderOpen key="i" {...icon} />,
          ],
          [
            "source",
            "Source",
            "Source monitor: mark In and Out, then insert or overwrite",
            <Clapperboard key="i" {...icon} />,
          ],
        ] as const)
      : []
    ).map(([id, name, title, i]) => ({
      id,
      name,
      label: name,
      title,
      icon: i,
      badge: id === "media" && sequence.assets.length ? String(sequence.assets.length) : undefined,
      panel: false,
      active: view === id,
      onClick: () => setView(id),
    })),
    {
      id: "inspector",
      name: "Inspector",
      label: "Inspector",
      title: "Settings of the selected clip, or of the project",
      icon: <SlidersHorizontal {...icon} />,
      panel: false,
      active: compact ? view === "inspector" : !dockShowsPanel,
      onClick: () => setView("inspector"),
    },
    ...(
      [
        [
          "autocap",
          "Auto-captions",
          "Captions",
          "Transcribe captions on this device, or import / download .srt and .vtt subtitle files",
          <Captions key="i" {...icon} />,
          undefined,
        ],
        [
          "smartcut",
          "Smart cut",
          "Smart cut",
          "Cut pauses, filler words, stutters and retakes from a talking clip",
          <WandSparkles key="i" {...icon} />,
          undefined,
        ],
        [
          "brand",
          projectKit ? `Brand kit · ${projectKit.name}` : "Brand kit",
          "Brand",
          "Brand kit: colours, font and logo for titles and captions",
          <Palette key="i" {...icon} />,
          undefined,
        ],
        [
          "mixer",
          `Mixer${solo ? " · Solo" : ""}`,
          "Mixer",
          "Track faders, pan, mute and solo",
          <SlidersVertical key="i" {...icon} />,
          solo ? "S" : undefined,
        ],
        [
          "loudness",
          `Loudness${gain ? ` · ${gain}` : ""}`,
          "Loudness",
          "Measure loudness (LUFS) and normalise the mix",
          <Gauge key="i" {...icon} />,
          gain || undefined,
        ],
        [
          "notes",
          `Notes${sequence.notes?.length ? ` (${undone})` : ""}`,
          "Notes",
          "Review notes pinned to the timeline (N adds one)",
          <StickyNote key="i" {...icon} />,
          undone ? String(undone) : undefined,
        ],
        [
          "markers",
          `Markers${sequence.markers?.length ? ` (${sequence.markers.length})` : ""}`,
          "Markers",
          "Named, coloured markers: M adds one, Shift+M / Alt+M jump between them",
          <Flag key="i" {...icon} />,
          sequence.markers?.length ? String(sequence.markers.length) : undefined,
        ],
      ] as const
    ).map(([id, name, label, title, i, badge]) => ({
      id,
      name,
      label,
      title,
      icon: i,
      badge,
      panel: true,
      active: panel === id && view === "panel",
      onClick: () => showPanel(id),
    })),
  ];
  // Project and export commands (the top bar's menus and buttons).
  const newProject = () => {
    if (sequence.items.length || sequence.assets.length) {
      if (!window.confirm("Start a new sequence? Save project first to keep this edit.")) return;
    }
    setSequence(fresh());
    setFiles(new Map());
    setUndo([]);
    setRedo([]);
    setSelected("");
    setSource("");
    setStorageError("");
  };
  const saveProject = () =>
    download(
      new Blob([JSON.stringify(sequence, null, 2)], { type: "application/json" }),
      `${sequence.name.replace(/[^a-z0-9_-]/gi, "_")}.reelseq.json`,
    );
  const exportVideo = () =>
    void run("Preparing export…", async (signal) => {
      const result = await exportSequence(
        structuredClone(sequence),
        new Map(files),
        resolution,
        signal,
        setBusy,
      );
      signal.throwIfAborted();
      download(result.blob, `${sequence.name.replace(/[^a-z0-9_-]/gi, "_")}.${result.extension}`);
      toast.success(`Sequence exported at ${result.width}×${result.height}.`);
    });
  const exportWavFile = () =>
    void run("Preparing WAV…", async (signal) => {
      const bits = wavBits;
      const result = await exportWav(
        structuredClone(sequence),
        new Map(files),
        bits,
        signal,
        setBusy,
      );
      signal.throwIfAborted();
      download(result.blob, `${sequence.name.replace(/[^a-z0-9_-]/gi, "_")}.wav`);
      const length = `${Math.floor(result.seconds / 60)}:${String(Math.round(result.seconds % 60)).padStart(2, "0")}`;
      const what = `${bits === 32 ? "32-bit float" : `${bits}-bit`} WAV (48 kHz stereo, ${length})`;
      const over = result.peak > 0 ? `+${result.peak.toFixed(1)} dBFS` : "";
      if (over && bits !== 32)
        toast.warning(`Exported a ${what}, but peaks reached ${over} and were clipped.`, {
          description:
            "Lower the output gain (Mixer or Loudness), or export 32-bit float to keep the peaks.",
          duration: 10000,
        });
      else
        toast.success(`Exported a ${what}.`, {
          description: over
            ? `Peaks reach ${over}; the float file keeps them, but turn the output gain down before delivery.`
            : undefined,
        });
    });
  const exportXml = () => {
    const r = sequenceToFcpXml(sequence, resolution);
    download(
      new Blob([r.xml], { type: "application/xml" }),
      `${sequence.name.replace(/[^a-z0-9_-]/gi, "_")}.xml`,
    );
    toast.success(`Exported ${r.clips} clips for Premiere Pro / DaVinci Resolve.`, {
      description: [
        "Put the .xml next to your media files, import it, then relink the media when asked.",
        ...(r.notes.length ? ["Not carried over:", ...r.notes.map((n) => `• ${n}`)] : []),
      ].join("\n"),
      duration: 12000,
      className: "seq-toast-multiline",
    });
  };
  const exportOtio = () => {
    const r = sequenceToOtio(sequence);
    download(
      new Blob([r.json], { type: "application/json" }),
      `${sequence.name.replace(/[^a-z0-9_-]/gi, "_")}.otio`,
    );
    toast.success(
      `Exported ${r.clips} clip${r.clips === 1 ? "" : "s"} on ${r.tracks} track${r.tracks === 1 ? "" : "s"} as OpenTimelineIO.`,
      {
        description: [
          "Put the .otio next to your media files, then in DaVinci Resolve use File › Import › Timeline (or open it with OTIO tools), and relink the media when asked.",
          ...(r.notes.length ? ["Not carried over:", ...r.notes.map((n) => `• ${n}`)] : []),
        ].join("\n"),
        duration: 12000,
        className: "seq-toast-multiline",
      },
    );
  };
  const exportGifFile = (options: GifOptions) =>
    void run("Preparing GIF…", async (signal) => {
      const r = await exportGif(
        structuredClone(sequence),
        new Map(files),
        options,
        signal,
        setBusy,
      );
      signal.throwIfAborted();
      download(r.blob, `${sequence.name.replace(/[^a-z0-9_-]/gi, "_")}.gif`);
      const size =
        r.blob.size < 1e6
          ? `${Math.max(1, Math.round(r.blob.size / 1e3))} KB`
          : `${(r.blob.size / 1e6).toFixed(1)} MB`;
      toast.success(
        `Exported a ${r.width}×${r.height} GIF: ${r.frames} frames at ${r.fps} fps, ${r.seconds.toFixed(1)} s, ${size}.`,
      );
    });
  const exportStill = () =>
    void run("Exporting frame…", async (signal) => {
      const at = Math.min(frame, Math.max(0, totalFrames(sequence) - 1));
      const r = await exportFrame(
        structuredClone(sequence),
        new Map(files),
        at,
        resolution,
        signal,
      );
      signal.throwIfAborted();
      download(
        r.blob,
        `${sequence.name.replace(/[^a-z0-9_-]/gi, "_")}_frame${String(at).padStart(5, "0")}.png`,
      );
      toast.success(`Exported frame ${at} as a ${r.width}×${r.height} PNG.`);
    });
  const noMedia = !sequence.items.some((c) => !c.title);
  const noSound = !sequence.items.some((c) => !c.title && assetOf(sequence, c).hasAudio);
  // The workspace's parts, arranged below as resizable panes (wide screens) or tabs (narrow).
  const binPane = (
    <aside className="seq-bin">
      <div className="seq-panel-heading">
        <span>MEDIA BIN · {sequence.assets.length}</span>
        <button onClick={() => importInput.current?.click()}>+ Import</button>
      </div>
      <p className="seq-subtle">
        Drag media to a track, or use + V1 / + A1. Videos include their audio.
      </p>
      <label className="seq-subtle seq-keep">
        <input
          type="checkbox"
          checked={keepMedia}
          onChange={(e) => {
            const on = e.target.checked;
            setKeepMediaState(on);
            setRememberMedia(on);
            if (on) files.forEach((f, id) => void keepFile(id, f));
            else void pruneMedia("", new Set());
          }}
        />
        Keep media after refresh (stored only in this browser; applies to both editors)
      </label>
      <div className="seq-assets">
        {!sequence.assets.length && (
          <button className="seq-import-empty" onClick={() => importInput.current?.click()}>
            ＋<strong>Bring your footage</strong>
            <span>
              Videos, music and images
              <br />
              Multiple files supported
            </span>
          </button>
        )}
        {sequence.assets.map((a) => (
          <div
            key={a.id}
            className={`seq-asset ${source === a.id ? "is-selected" : ""}`}
            draggable={!busy && files.has(a.id)}
            onDragStart={(e) =>
              e.dataTransfer.setData("application/x-reelcraft", JSON.stringify({ asset: a.id }))
            }
          >
            <button
              className="seq-asset-name"
              onClick={() => {
                setSource(a.id);
                // On narrow screens the source monitor is its own tab.
                if (compact) setView("source");
              }}
            >
              <span>{a.kind === "video" ? "▣" : a.kind === "image" ? "▧" : "♫"}</span>
              <strong>{a.name}</strong>
            </button>
            <small>
              {a.kind === "image" ? "Image" : `${a.duration.toFixed(1)} s`} · {a.kind}
            </small>
            <div className="seq-actions">
              <button
                className="seq-remove"
                aria-label={`Remove ${a.name} from the bin`}
                title="Remove from bin"
                onClick={() => {
                  const uses = sequence.items.filter((c) => c.assetId === a.id).length;
                  if (
                    uses &&
                    !window.confirm(
                      `Remove "${a.name}" and its ${uses} clip${uses === 1 ? "" : "s"} from the timeline? You can undo this.`,
                    )
                  )
                    return;
                  commit((s) => removeAsset(s, a.id));
                  if (source === a.id) setSource("");
                  if (sequence.items.some((c) => c.id === selected && c.assetId === a.id))
                    setSelected("");
                  toast.success(`Removed ${a.name}`, {
                    description: "Use Undo to bring it back.",
                  });
                }}
              >
                Remove
              </button>
              {!files.has(a.id) ? (
                <button
                  onClick={() => {
                    relinkId.current = a.id;
                    relinkInput.current?.click();
                  }}
                >
                  Relink source
                </button>
              ) : (
                <>
                  {a.kind !== "audio" && (
                    <button
                      onClick={() =>
                        commit((s) =>
                          addItem(
                            s,
                            a.id,
                            "V1",
                            Math.max(0, ...s.items.filter((c) => c.track === "V1").map(end)),
                          ),
                        )
                      }
                    >
                      + V1
                    </button>
                  )}
                  {a.hasAudio && (
                    <button
                      onClick={() =>
                        commit((s) =>
                          addItem(
                            s,
                            a.id,
                            "A1",
                            Math.max(0, ...s.items.filter((c) => c.track === "A1").map(end)),
                          ),
                        )
                      }
                    >
                      + A1
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
  const sourcePane = (
    <div className="seq-source-pane">
      <Source
        active={active}
        asset={sourceAsset}
        file={sourceAsset ? files.get(sourceAsset.id) : undefined}
        fps={sequence.fps}
        timeRef={sourceTime}
        shuttleRef={sourceShuttle}
        targets={{
          video: sequence.targets?.video ?? "V1",
          audio: sequence.targets?.audio ?? "A1",
        }}
        disabled={!!busy}
        onMark={(which) => (which === "clear" ? clearMarks(true) : markSource(which))}
        onEdit={threePoint}
        onTarget={(t) => commit((s) => setTarget(s, t))}
      />
    </div>
  );
  const monitorPane = (
    <SequencePreview
      sequence={sequence}
      files={files}
      frame={frame}
      onFrame={setFrame}
      disabled={!!busy || !active}
      seekVersion={seekVersion}
      transport={transport}
      selected={selected}
      onSelect={(c) => pick(c, false)}
      banner={notesAt(sequence.notes, frame, sequence.fps * 2)}
      onBanner={openNote}
      onActivate={(c) => {
        if (c.title) requestAnimationFrame(() => titleText.current?.select());
      }}
      onTransform={(id, at, values, gesture) =>
        commit((s) => {
          const c = s.items.find((x) => x.id === id);
          return c ? patchItem(s, id, valuesPatch(c, at, values)) : s;
        }, gesture)
      }
      maskEdit={
        clip &&
        maskEditing === clip.id &&
        clip.colorGrade?.mask &&
        !trackOf(sequence, clip.track).locked
          ? {
              id: clip.id,
              onChange: (mask, gesture) =>
                commit((s) => {
                  const c = s.items.find((x) => x.id === clip.id);
                  return c?.colorGrade
                    ? patchItem(s, c.id, { colorGrade: { ...c.colorGrade, mask } })
                    : s;
                }, gesture),
              onDone: () => setMaskEditTarget(null),
            }
          : undefined
      }
    />
  );
  const inspectorPane = (
    <aside className="seq-inspector">
      <div className="seq-panel-heading">INSPECTOR</div>
      <label className="seq-field">
        Project name
        <input
          value={sequence.name}
          maxLength={80}
          onChange={(e) => commit((s) => ({ ...s, name: e.target.value }))}
        />
      </label>
      <div className="seq-field-pair">
        <label className="seq-field">
          Canvas
          <select
            value={sequence.aspect}
            onChange={(e) =>
              commit((s) => ({ ...s, aspect: e.target.value as Sequence["aspect"] }))
            }
          >
            <option>16:9</option>
            <option>9:16</option>
            <option>1:1</option>
          </select>
        </label>
        <label className="seq-field">
          Frame rate
          <select
            value={sequence.fps}
            onChange={(e) => commit((s) => changeFps(s, Number(e.target.value) as 24 | 30))}
          >
            <option value={24}>24 fps</option>
            <option value={30}>30 fps</option>
          </select>
        </label>
      </div>
      <fieldset className="seq-enhancer">
        <h2>Video Enhancer</h2>
        <p className="seq-subtle">
          Applies to the entire sequence. Preview and export use the same adjustments.
        </p>
        <button
          aria-pressed={enhancement.enabled}
          onClick={() => updateEnhancement({ enabled: !enhancement.enabled })}
        >
          {enhancement.enabled ? "Enhancement on · Compare original" : "Enable enhancement"}
        </button>
        <div className="seq-actions">
          <button onClick={() => updateEnhancement(ENHANCE_PRESETS.balanced)}>Balanced</button>
          <button onClick={() => updateEnhancement(ENHANCE_PRESETS.lowLight)}>Low light</button>
          <button onClick={() => updateEnhancement(ENHANCE_PRESETS.vivid)}>Vivid</button>
        </div>
        <fieldset disabled={!enhancement.enabled}>
          <Numeric
            label="Exposure (stops)"
            value={enhancement.exposure}
            min={-2}
            max={2}
            step={0.1}
            onChange={(v) => updateEnhancement({ exposure: v })}
          />
          <Numeric
            label="Contrast (%)"
            value={enhancement.contrast * 100}
            min={50}
            max={150}
            onChange={(v) => updateEnhancement({ contrast: v / 100 })}
          />
          <Numeric
            label="Saturation (%)"
            value={enhancement.saturation * 100}
            min={0}
            max={200}
            onChange={(v) => updateEnhancement({ saturation: v / 100 })}
          />
          <Numeric
            label="Sharpen (%)"
            value={enhancement.sharpen * 100}
            min={0}
            max={100}
            onChange={(v) => updateEnhancement({ sharpen: v / 100 })}
          />
        </fieldset>
        <button onClick={() => updateEnhancement(DEFAULT_ENHANCEMENT)}>Reset enhancement</button>
        <p className="seq-subtle">
          Export: {outputSize.width}×{outputSize.height} · {sequence.fps} fps. Lower-resolution
          media is upscaled; enhancement cannot reconstruct missing detail. 4K uses more memory and
          rendering time.
        </p>
      </fieldset>
      {clip ? (
        <fieldset disabled={sequence.tracks.find((t) => t.id === clip.track)?.locked}>
          <h2>{assetOf(sequence, clip).name}</h2>
          <div className="seq-actions seq-attr-actions">
            <button type="button" onClick={() => copyAttributes(clip)}>
              Copy attributes
            </button>
            <button type="button" disabled={!copied} onClick={() => setPasting(true)}>
              Paste attributes…
            </button>
          </div>
          {(copied || selection.length > 1) && (
            <p className="seq-subtle">
              {copied ? `Copied: ${copied.name}.` : ""}
              {selection.length > 1 ? ` ${selection.length} clips selected.` : ""}
            </p>
          )}
          <label className="seq-field">
            Track
            <select
              value={clip.track}
              onChange={(e) => patch({ track: e.target.value as TrackId })}
            >
              {sequence.tracks.map((t) => (
                <option key={t.id}>{t.id}</option>
              ))}
            </select>
          </label>
          <div className="seq-field-pair">
            <Numeric
              label="Start (frames)"
              value={clip.start}
              onChange={(v) => patch({ start: v })}
              min={0}
            />
            <Numeric
              label="Length (frames)"
              value={clip.frames}
              onChange={(v) => patch({ frames: v })}
              min={1}
            />
          </div>
          {clip.title ? (
            <TitleControls
              title={clip.title}
              textRef={titleText}
              onApplyToCaptions={() => restyleCaptions(clip)}
              brandFont={
                projectKit?.fontFile
                  ? { family: kitFamily(projectKit), label: projectKit.name }
                  : undefined
              }
              onChange={(t, key) =>
                commit((s) => {
                  const c = s.items.find((x) => x.id === clip.id);
                  return c?.title ? patchItem(s, c.id, { title: { ...c.title, ...t } }) : s;
                }, `title-${key}-${clip.id}`)
              }
              onPreset={(p) =>
                commit((s) => {
                  const c = s.items.find((x) => x.id === clip.id);
                  return c?.title
                    ? patchItem(s, c.id, {
                        title: {
                          ...c.title,
                          ...(projectKit ? brandPreset(p.title, projectKit) : p.title),
                          text: c.title.text,
                        },
                        x: p.place.x,
                        y: p.place.y,
                      })
                    : s;
                })
              }
            />
          ) : (
            <Numeric
              label="Source in (seconds)"
              value={clip.sourceIn}
              step={1 / sequence.fps}
              min={0}
              onChange={(v) => patch({ sourceIn: v })}
            />
          )}
          <p className="seq-subtle seq-keyhint">
            ◆ sets a keyframe at the playhead. Once a value has keyframes, editing it at the
            playhead adds or updates one; ✕ stops animating it.
          </p>
          {!clip.title && (
            <Keyed
              label="Volume (%)"
              prop="volume"
              clip={clip}
              frame={frame}
              min={0}
              max={100}
              onPatch={patch}
              onSeek={seek}
            />
          )}
          {!clip.title && assetOf(sequence, clip).hasAudio && (
            <AudioFxControls clip={clip} commit={commit} />
          )}
          {videoTrack(clip.track) && (
            <>
              <div className="seq-field-pair">
                <Keyed
                  label="Position X (%)"
                  prop="x"
                  clip={clip}
                  frame={frame}
                  min={0}
                  max={100}
                  onPatch={patch}
                  onSeek={seek}
                />
                <Keyed
                  label="Position Y (%)"
                  prop="y"
                  clip={clip}
                  frame={frame}
                  min={0}
                  max={100}
                  onPatch={patch}
                  onSeek={seek}
                />
              </div>
              <div className="seq-field-pair">
                <Keyed
                  label="Scale (%)"
                  prop="scale"
                  clip={clip}
                  frame={frame}
                  min={10}
                  max={300}
                  onPatch={patch}
                  onSeek={seek}
                />
                <Keyed
                  label="Opacity (%)"
                  prop="opacity"
                  clip={clip}
                  frame={frame}
                  min={0}
                  max={100}
                  onPatch={patch}
                  onSeek={seek}
                />
              </div>
              <Keyed
                label="Rotation (°)"
                prop="rotation"
                clip={clip}
                frame={frame}
                unit={1}
                min={-360}
                max={360}
                onPatch={patch}
                onSeek={seek}
              />
              <div className="seq-field-pair">
                <Keyed
                  label="Crop left (%)"
                  prop="cropLeft"
                  clip={clip}
                  frame={frame}
                  min={0}
                  max={90}
                  onPatch={patch}
                  onSeek={seek}
                />
                <Keyed
                  label="Crop right (%)"
                  prop="cropRight"
                  clip={clip}
                  frame={frame}
                  min={0}
                  max={90}
                  onPatch={patch}
                  onSeek={seek}
                />
              </div>
              <div className="seq-field-pair">
                <Keyed
                  label="Crop top (%)"
                  prop="cropTop"
                  clip={clip}
                  frame={frame}
                  min={0}
                  max={90}
                  onPatch={patch}
                  onSeek={seek}
                />
                <Keyed
                  label="Crop bottom (%)"
                  prop="cropBottom"
                  clip={clip}
                  frame={frame}
                  min={0}
                  max={90}
                  onPatch={patch}
                  onSeek={seek}
                />
              </div>
              <p className="seq-subtle">
                Or work on the picture: drag to move, corners to scale, the knob to rotate, and Crop
                for edge handles.
              </p>
              <CompositingControls clip={clip} commit={commit} />
              <div className="seq-effects" role="group" aria-label="Effects">
                <span className="seq-transition-title">Effects</span>
                <Keyed
                  label="Blur (%)"
                  prop="blur"
                  clip={clip}
                  frame={frame}
                  min={0}
                  max={100}
                  onPatch={patch}
                  onSeek={seek}
                />
                <div className="seq-field-pair">
                  <Keyed
                    label="Sharpen (%)"
                    prop="sharpen"
                    clip={clip}
                    frame={frame}
                    min={0}
                    max={100}
                    onPatch={patch}
                    onSeek={seek}
                  />
                  <Keyed
                    label="Vignette (%)"
                    prop="vignette"
                    clip={clip}
                    frame={frame}
                    min={0}
                    max={100}
                    onPatch={patch}
                    onSeek={seek}
                  />
                </div>
              </div>
              {!clip.title && (
                <>
                  <label className="seq-field">
                    Fit
                    <select
                      value={clip.fit}
                      onChange={(e) => patch({ fit: e.target.value as Item["fit"] })}
                    >
                      <option value="contain">Contain</option>
                      <option value="cover">Fill / crop</option>
                    </select>
                  </label>
                  <details className="seq-colour" open>
                    <summary>Colour</summary>
                    <div className="seq-colour-body">
                      <ScopesPanel note="Measures the program monitor (all tracks, after the Video Enhancer)." />
                      <GradeControls
                        maskTarget={clip.id}
                        maskClock={{
                          t:
                            frame >= clip.start && frame < end(clip)
                              ? clip.sourceIn + (frame - clip.start) / sequence.fps
                              : null,
                          // A key's source time → the timeline frame showing it.
                          seek: (t) =>
                            seek(clip.start + Math.round((t - clip.sourceIn) * sequence.fps)),
                          range: [clip.sourceIn, clip.sourceIn + (clip.frames - 1) / sequence.fps],
                          // Still images don't move; only video clips can be tracked.
                          track:
                            assetOf(sequence, clip).kind === "video"
                              ? ({ dir, ...req }) => {
                                  const file = files.get(clip.assetId);
                                  if (!file)
                                    return Promise.reject(
                                      new Error("Relink this clip's media to track."),
                                    );
                                  return trackMask({
                                    ...req,
                                    file,
                                    to:
                                      dir > 0
                                        ? clip.sourceIn + (clip.frames - 1) / sequence.fps
                                        : clip.sourceIn,
                                    rate: sequence.fps,
                                  });
                                }
                              : undefined,
                        }}
                        value={clip.colorGrade}
                        onChange={(colorGrade) =>
                          commit((s) => patchItem(s, clip.id, { colorGrade }), `cgrade-${clip.id}`)
                        }
                        onApplyAll={() => {
                          commit((s) => ({
                            ...s,
                            items: s.items.map((i) =>
                              videoTrack(i.track) && !trackOf(s, i.track)?.locked
                                ? { ...i, colorGrade: clip.colorGrade }
                                : i,
                            ),
                          }));
                          toast.success("Applied this grade to every unlocked video clip.");
                        }}
                      />
                      <SequenceColourMatch
                        sequence={sequence}
                        files={files}
                        clip={clip}
                        apply={(edit) => commit(edit)}
                      />
                      <LookControls
                        value={clip.grade}
                        onChange={(grade) =>
                          commit((s) => patchItem(s, clip.id, { grade }), `look-${clip.id}`)
                        }
                        onApplyAll={(grade) => {
                          commit((s) => ({
                            ...s,
                            items: s.items.map((i) =>
                              videoTrack(i.track) && !trackOf(s, i.track)?.locked
                                ? { ...i, grade: { ...grade } }
                                : i,
                            ),
                          }));
                          toast.success("Applied this look to every unlocked video clip.");
                        }}
                        onLookDeleted={(id) =>
                          commit((s) => ({
                            ...s,
                            items: s.items.map((i) =>
                              i.grade?.lookId === id ? { ...i, grade: undefined } : i,
                            ),
                          }))
                        }
                      />
                    </div>
                  </details>
                </>
              )}
            </>
          )}
          <div className="seq-field-pair">
            <Numeric
              label="Fade in (frames)"
              value={clip.fadeIn}
              min={0}
              onChange={(v) => patch({ fadeIn: v })}
            />
            <Numeric
              label="Fade out (frames)"
              value={clip.fadeOut}
              min={0}
              onChange={(v) => patch({ fadeOut: v })}
            />
          </div>
          <TransitionControls sequence={sequence} clip={clip} commit={commit} />
          <p className="seq-subtle">Fades affect picture and audio. V3 overlays V2 and V1.</p>
        </fieldset>
      ) : (
        <div className="seq-inspector-empty">
          Select a timeline clip to trim, position, animate, mix and add fades.
        </div>
      )}
    </aside>
  );
  const panelPane = panel && (
    <>
      {brandOpen && (
        <BrandKitPanel
          sequence={sequence}
          setProjectKit={(brandKitId) => commit((s) => ({ ...s, brandKitId }))}
          onApplyAll={applyKit}
          onAddLogo={addLogo}
          onClose={() => setPanel(null)}
        />
      )}
      {mixerOpen && (
        <MixerPanel
          sequence={sequence}
          frame={frame}
          commit={commit}
          onClose={() => setPanel(null)}
        />
      )}
      {loudOpen && (
        <LoudnessPanel
          sequence={sequence}
          files={files}
          frame={frame}
          setGain={(gain, key) => commit((s) => ({ ...s, outputGain: gain || undefined }), key)}
          onSeek={seek}
          onClose={() => setPanel(null)}
        />
      )}
      {notesOpen && (
        <NotesPanel
          sequence={sequence}
          frame={frame}
          focus={focusNote}
          onFocused={() => setFocusNote(null)}
          change={(notes, key) => commit((s) => ({ ...s, notes }), key)}
          onSeek={seek}
          onAdd={newNote}
          onClose={() => setPanel(null)}
        />
      )}
      {markersOpen && (
        <MarkersPanel
          sequence={sequence}
          frame={frame}
          focus={focusMarker}
          onFocused={() => setFocusMarker(null)}
          change={(markers, key) => commit((s) => ({ ...s, markers }), key)}
          onSeek={seek}
          onAdd={() => newMarker()}
          onAddFromMarks={markerFromMarks}
          onMarkRange={markMarkerRange}
          onClose={() => setPanel(null)}
        />
      )}
      {smartcut && (
        <SmartCutPanel
          sequence={sequence}
          files={files}
          clip={clip}
          apply={(edit) => commit(edit)}
          onSeek={seek}
          onPreview={setCutPreview}
          onClose={() => setPanel(null)}
        />
      )}
      {autocap && (
        <AutoCaptionPanel
          sequence={sequence}
          files={files}
          clip={clip}
          getSequence={() => seqRef.current}
          apply={(edit) => commit(edit)}
          onClose={() => setPanel(null)}
        />
      )}
    </>
  );
  const timelinePane = (
    <section className="seq-timeline">
      <div className="seq-timeline-toolbar">
        <div className="seq-actions">
          <button
            disabled={!!busy || !undo.length}
            onClick={() => {
              const previous = undo.at(-1)!;
              setRedo((h) => [...h, sequence]);
              setUndo((h) => h.slice(0, -1));
              setSequence(previous);
            }}
            aria-label="Undo"
            title="Undo"
          >
            <Undo2 aria-hidden size={15} />
          </button>
          <button
            disabled={!!busy || !redo.length}
            onClick={() => {
              const next = redo.at(-1)!;
              setUndo((h) => [...h, sequence]);
              setRedo((h) => h.slice(0, -1));
              setSequence(next);
            }}
            aria-label="Redo"
            title="Redo"
          >
            <Redo2 aria-hidden size={15} />
          </button>
          <span className="seq-tb-sep" aria-hidden />
          <div className="seq-tools" role="radiogroup" aria-label="Timeline tool">
            {TRIM_TOOLS.map((x) => (
              <button
                key={x.id}
                role="radio"
                aria-checked={tool === x.id}
                title={`${x.hint} (${x.key})`}
                onClick={() => setTool(x.id)}
              >
                {x.label}
              </button>
            ))}
          </div>
          <span className="seq-tb-sep" aria-hidden />
          <button
            disabled={!!busy || !clip}
            aria-label="Split at playhead"
            title="Split the selected clip at the playhead"
            onClick={() => clip && commit((s) => splitItem(s, clip.id, frame))}
          >
            <Scissors aria-hidden size={15} />
          </button>
          <button
            disabled={!!busy || !clip}
            aria-label="Delete"
            title="Delete the selected clip, leaving a gap"
            onClick={() => clip && commit((s) => deleteItem(s, clip.id))}
          >
            <Trash2 aria-hidden size={15} />
          </button>
          <button
            disabled={!!busy || !clip}
            aria-label="Ripple delete (this track)"
            title="Delete the selected clip and close the gap on its track"
            onClick={() => clip && commit((s) => deleteItem(s, clip.id, true))}
          >
            Ripple delete
          </button>
          <button
            disabled={!!busy || !clip}
            title="Cut the selected clip from its start to the playhead and close the gap (Q)"
            onClick={() => clip && trimToPlayhead(clip, "q")}
            aria-label="Trim start to playhead"
          >
            <ArrowLeftToLine aria-hidden size={15} />
          </button>
          <button
            disabled={!!busy || !clip}
            title="Cut the selected clip from the playhead to its end and close the gap (W)"
            onClick={() => clip && trimToPlayhead(clip, "w")}
            aria-label="Trim end to playhead"
          >
            <ArrowRightToLine aria-hidden size={15} />
          </button>
          <button
            disabled={!!busy || !clip}
            title="Move the selected clip's nearer edge to the playhead (E)"
            onClick={() => clip && trimToPlayhead(clip, "e")}
            aria-label="Extend to playhead"
          >
            <MoveHorizontal aria-hidden size={15} />
          </button>
          <span className="seq-tb-sep" aria-hidden />
          <div className="seq-tools seq-marks" role="group" aria-label="Timeline marks">
            <button
              disabled={!!busy}
              title="Mark the timeline In at the playhead (I)"
              onClick={() => markTimeline("in")}
              aria-label="Mark in"
            >
              In
            </button>
            <button
              disabled={!!busy}
              title="Mark the timeline Out at the playhead (O)"
              onClick={() => markTimeline("out")}
              aria-label="Mark out"
            >
              Out
            </button>
            <button
              disabled={!!busy || !clip}
              title="Mark the selected clip's span (X)"
              onClick={() => clip && commit((s) => markClip(s, clip.id))}
              aria-label="Mark clip"
            >
              Clip
            </button>
            <button
              disabled={!!busy || (sequence.markIn === undefined && sequence.markOut === undefined)}
              title="Clear the timeline In and Out (Alt+X)"
              onClick={() => clearMarks(false)}
              aria-label="Clear marks"
            >
              Clear
            </button>
            <button
              disabled={!!busy || sequence.markIn === undefined || sequence.markOut === undefined}
              title="Remove the marked range on unlocked tracks, leaving a gap (;)"
              onClick={() => liftOrExtract(false)}
            >
              Lift
            </button>
            <button
              disabled={!!busy || sequence.markIn === undefined || sequence.markOut === undefined}
              title="Remove the marked range on unlocked tracks and close the gap (')"
              onClick={() => liftOrExtract(true)}
            >
              Extract
            </button>
          </div>
          <span className="seq-tb-sep" aria-hidden />
          <button disabled={!!busy} onClick={newTitle}>
            ＋ Title
          </button>
          <button disabled={!!busy} title="Pin a note at the playhead (N)" onClick={newNote}>
            ＋ Note
          </button>
        </div>
        <label className="seq-zoom">
          <ZoomIn aria-hidden size={14} />
          <span className="seq-visually-hidden">Zoom</span>
          <input
            aria-label="Timeline zoom"
            type="range"
            min={15}
            max={100}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
          />
        </label>
      </div>
      <div className="seq-timeline-scroll">
        <div className="seq-ruler" style={{ width: width + 140 }}>
          <span className="seq-track-label">TIMELINE</span>
          <div style={{ width }}>
            {Array.from({ length: Math.ceil(timelineSeconds / 5) }, (_, i) => (
              <button
                disabled={!!busy}
                key={i}
                style={{ left: i * 5 * zoom }}
                onClick={() =>
                  seek(Math.min(i * 5 * sequence.fps, Math.max(0, totalFrames(sequence) - 1)))
                }
              >
                {i * 5}s
              </button>
            ))}
            {(sequence.markIn !== undefined || sequence.markOut !== undefined) && (
              <i
                className={`seq-mark-range ${sequence.markIn === undefined ? "out-only" : sequence.markOut === undefined ? "in-only" : ""}`}
                aria-hidden="true"
                title={`Timeline ${sequence.markIn !== undefined ? `In ${timecode(sequence.markIn, sequence.fps)}` : ""}${sequence.markIn !== undefined && sequence.markOut !== undefined ? " · " : ""}${sequence.markOut !== undefined ? `Out ${timecode(sequence.markOut, sequence.fps)}` : ""}`}
                style={{
                  left: ((sequence.markIn ?? sequence.markOut)! / sequence.fps) * zoom,
                  width:
                    sequence.markIn !== undefined && sequence.markOut !== undefined
                      ? ((sequence.markOut - sequence.markIn + 1) / sequence.fps) * zoom
                      : 2,
                }}
              />
            )}
            {sortMarkers(sequence.markers ?? []).map((m) => {
              const label = `${m.name || "Marker"} · ${markerColor(m.color).label} · ${timecode(m.frame, sequence.fps)}${m.duration ? `–${timecode(m.frame + m.duration - 1, sequence.fps)}` : ""}`;
              return (
                <Fragment key={m.id}>
                  {!!m.duration && (
                    <i
                      className="seq-marker-span"
                      aria-hidden="true"
                      style={{
                        left: (m.frame / sequence.fps) * zoom,
                        width: (m.duration / sequence.fps) * zoom,
                        ["--marker" as string]: markerColor(m.color).hex,
                      }}
                    />
                  )}
                  <button
                    type="button"
                    className="seq-markerflag"
                    style={{
                      left: (m.frame / sequence.fps) * zoom,
                      ["--marker" as string]: markerColor(m.color).hex,
                    }}
                    title={`${label}${m.comment ? `\n${m.comment}` : ""}`}
                    aria-label={`Marker ${label}`}
                    onClick={() => {
                      seek(m.frame);
                      openMarkers(m.id);
                    }}
                  />
                </Fragment>
              );
            })}
            {sortNotes(sequence.notes ?? []).map((n) => (
              <button
                key={n.id}
                type="button"
                className={`seq-notepin ${n.done ? "done" : ""}`}
                style={{ left: (n.frame / sequence.fps) * zoom }}
                title={`${timecode(n.frame, sequence.fps)} · ${n.text.trim() || "Empty note"}`}
                aria-label={`Note at ${timecode(n.frame, sequence.fps)}: ${n.text.trim() || "empty"}`}
                onClick={() => {
                  seek(n.frame);
                  openNote(n.id);
                }}
              />
            ))}
          </div>
        </div>
        {[...sequence.tracks.slice(0, 3).reverse(), ...sequence.tracks.slice(3)].map((t) => (
          <div key={t.id} className="seq-track" style={{ width: width + 140 }}>
            <div
              className={`seq-track-label ${!t.muted && !trackHeard(sequence, t.id) ? "silenced" : ""}`}
              title={
                !t.muted && !trackHeard(sequence, t.id)
                  ? "Silent while another track is soloed"
                  : undefined
              }
            >
              <strong>
                {t.id}
                {t.solo && <span className="seq-solo-badge">S</span>}
              </strong>
              <div>
                <button
                  disabled={!!busy}
                  aria-label={`${t.locked ? "Unlock" : "Lock"} ${t.id}`}
                  aria-pressed={t.locked}
                  onClick={() =>
                    commit((s) => ({
                      ...s,
                      tracks: s.tracks.map((x) =>
                        x.id === t.id ? { ...x, locked: !x.locked } : x,
                      ),
                    }))
                  }
                >
                  {t.locked ? "🔒" : "Lock"}
                </button>
                <button
                  disabled={!!busy}
                  aria-label={`Mute ${t.id}`}
                  aria-pressed={t.muted}
                  onClick={() =>
                    commit((s) => ({
                      ...s,
                      tracks: s.tracks.map((x) => (x.id === t.id ? { ...x, muted: !x.muted } : x)),
                    }))
                  }
                >
                  M
                </button>
                {videoTrack(t.id) && (
                  <button
                    disabled={!!busy}
                    aria-label={`Hide ${t.id}`}
                    aria-pressed={t.hidden}
                    onClick={() =>
                      commit((s) => ({
                        ...s,
                        tracks: s.tracks.map((x) =>
                          x.id === t.id ? { ...x, hidden: !x.hidden } : x,
                        ),
                      }))
                    }
                  >
                    H
                  </button>
                )}
              </div>
            </div>
            <div
              className={`seq-lane ${videoTrack(t.id) ? "video" : "audio"} ${t.locked ? "locked" : ""}`}
              style={{ width, backgroundSize: `${zoom * 5}px 100%` }}
              onDragOver={(e) => {
                if (!t.locked && !busy) e.preventDefault();
              }}
              onDrop={(e) => drop(e, t.id)}
              onClick={(e) => {
                if (e.target === e.currentTarget && !busy)
                  seek(
                    Math.min(
                      Math.round(
                        ((e.clientX - e.currentTarget.getBoundingClientRect().left) / zoom) *
                          sequence.fps,
                      ),
                      Math.max(0, totalFrames(sequence) - 1),
                    ),
                  );
              }}
            >
              {sequence.items
                .filter((c) => c.track === t.id)
                .sort((a, b) => a.start - b.start)
                .map((c) => (
                  <button
                    key={c.id}
                    className={`seq-clip ${selected === c.id ? "selected" : also.includes(c.id) ? "also" : ""} ${c.title ? "title" : !files.has(c.assetId) ? "missing" : ""}`}
                    style={{
                      left: (c.start / sequence.fps) * zoom,
                      width: Math.max(5, (c.frames / sequence.fps) * zoom),
                    }}
                    disabled={!!busy}
                    draggable={!busy && !t.locked && tool === "select"}
                    data-tool={tool}
                    onPointerDown={
                      tool === "slip" || tool === "slide" ? (e) => startTrim(e, c, tool) : undefined
                    }
                    onPointerMove={moveTrim}
                    onPointerUp={endTrim}
                    onPointerCancel={endTrim}
                    onDragStart={(e) =>
                      gesture.current
                        ? e.preventDefault()
                        : e.dataTransfer.setData(
                            "application/x-reelcraft",
                            JSON.stringify({
                              item: c.id,
                              offset:
                                ((e.clientX - e.currentTarget.getBoundingClientRect().left) /
                                  zoom) *
                                sequence.fps,
                            }),
                          )
                    }
                    onClick={(e) => pick(c, e.shiftKey || e.metaKey || e.ctrlKey)}
                    aria-pressed={selection.includes(c.id)}
                    title={`${assetOf(sequence, c).name} · ${c.frames} frames`}
                  >
                    <span>{assetOf(sequence, c).name}</span>
                    <Waveform asset={assetOf(sequence, c)} item={c} fps={sequence.fps} />
                    {!t.locked &&
                      (tool === "select" || tool === "ripple" || tool === "roll") &&
                      (["in", "out"] as const).map((side) => (
                        <i
                          key={side}
                          className={`seq-trim-handle ${side} ${tool}`}
                          aria-hidden="true"
                          title={
                            tool === "roll"
                              ? "Drag to roll this edit point"
                              : `Drag to ${tool === "ripple" ? "ripple-trim" : "trim"} the ${side === "in" ? "start" : "end"}`
                          }
                          onPointerDown={(e) =>
                            startTrim(e, c, tool === "select" ? "trim" : tool, side)
                          }
                        />
                      ))}
                    {cutPreview?.itemId === c.id &&
                      cutPreview.ranges.map(([a, b]) => (
                        <i
                          key={`${a}-${b}`}
                          className="seq-cutmark"
                          aria-hidden="true"
                          style={{
                            left: ((a - c.start) / sequence.fps) * zoom,
                            width: Math.max(2, ((b - a) / sequence.fps) * zoom),
                          }}
                        />
                      ))}
                    {keyOffsets(c).map((f) => (
                      <i
                        key={f}
                        className="seq-keymark"
                        aria-hidden="true"
                        style={{
                          // Inset so markers on the first/last frame stay visible.
                          left: Math.min(
                            Math.max(4, (f / sequence.fps) * zoom),
                            (c.frames / sequence.fps) * zoom - 6,
                          ),
                        }}
                      />
                    ))}
                    {!!transitionFrames(sequence, c) && (
                      <i
                        className="seq-crossfade"
                        title={transitionLabel(c.transition?.kind, c.transition?.edge)}
                        style={{ width: (transitionFrames(sequence, c) / sequence.fps) * zoom }}
                      />
                    )}
                  </button>
                ))}
              <div className="seq-playhead" style={{ left: (frame / sequence.fps) * zoom }} />
            </div>
          </div>
        ))}
      </div>
      {trimHud && (
        <div
          className="seq-trim-hud"
          role="status"
          style={{ left: trimHud.x + 14, top: trimHud.y - 36 }}
        >
          {trimHud.text}
        </div>
      )}
      <footer className="seq-footer">
        <span>Local editing · 3-minute sequence limit · {sequence.items.length}/200 clips</span>
        <span>
          Autosave keeps edits{keepMedia ? " and media (in this browser)" : ""} · Sampled waveforms
        </span>
      </footer>
    </section>
  );
  return (
    <div className={`sequence-studio${compact ? " is-compact" : ""}`}>
      <header className="seq-topbar">
        <h1 className="seq-appname">
          Sequence Studio <span>BETA</span>
        </h1>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="seq-menu-trigger" disabled={!!busy}>
              File <ChevronDown aria-hidden size={14} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="seq-menu">
            <DropdownMenuItem onSelect={newProject}>New sequence</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openInput.current?.click()}>
              Open project…
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={saveProject}>Save project</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => importInput.current?.click()}>
              Import media…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="seq-projname" title="Project name (rename it in the inspector)">
          {sequence.name || "Untitled sequence"}
        </span>
        <div className="seq-topbar-end">
          <select
            aria-label="Export resolution"
            value={resolution}
            disabled={!!busy}
            onChange={(e) => setResolution(Number(e.target.value) as 720 | 1080 | 2160)}
          >
            <option value={720}>720p</option>
            <option value={1080}>1080p</option>
            <option value={2160}>
              {sequence.aspect === "16:9"
                ? "4K UHD · 3840×2160"
                : sequence.aspect === "9:16"
                  ? "4K portrait · 2160×3840"
                  : "2160×2160 square"}
            </option>
          </select>
          <button
            className="seq-primary"
            disabled={!!busy || !sequence.items.length}
            onClick={exportVideo}
          >
            Export sequence ↗
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="seq-menu-trigger" disabled={!!busy}>
                More exports <ChevronDown aria-hidden size={14} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="seq-menu"
              onCloseAutoFocus={(e) => {
                // A dialog chosen in the menu opens once the menu has let go of the focus.
                const chosen = dialogFromMenu.current;
                if (!chosen) return;
                e.preventDefault();
                dialogFromMenu.current = null;
                if (chosen === "edl") setEdlOpen(true);
                else setGifOpen(true);
              }}
            >
              <DropdownMenuLabel>Audio</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={String(wavBits)}
                onValueChange={(v) => {
                  const bits = Number(v);
                  if (validWavBits(bits)) setWavBits(bits);
                }}
              >
                {WAV_FORMATS.map((f) => (
                  <DropdownMenuRadioItem
                    key={f.bits}
                    value={String(f.bits)}
                    title={f.hint}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {f.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuItem
                disabled={noSound}
                title="The sequence's mix as a 48 kHz stereo WAV file, as heard in the preview"
                onSelect={exportWavFile}
              >
                Export WAV ↓
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Other editors</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={noMedia}
                title="Final Cut Pro 7 XML for Adobe Premiere Pro (File › Import) and DaVinci Resolve (File › Import › Timeline)"
                onSelect={exportXml}
              >
                Export XML (Premiere/Resolve)
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={noMedia}
                title="OpenTimelineIO (.otio) for DaVinci Resolve (File › Import › Timeline) and OTIO tools and plugins for Avid, Premiere Pro, Nuke Studio and pipelines"
                onSelect={exportOtio}
              >
                Export OTIO (OpenTimelineIO)
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={noMedia}
                title="CMX 3600 edit decision lists, one per track, for Premiere Pro, DaVinci Resolve, Avid and other editors"
                onSelect={() => {
                  dialogFromMenu.current = "edl";
                }}
              >
                Export EDL…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Pictures</DropdownMenuLabel>
              <DropdownMenuItem
                disabled={!sequence.items.length}
                title="An animated GIF of the sequence, or of its In to Out range"
                onSelect={() => {
                  dialogFromMenu.current = "gif";
                }}
              >
                Export GIF…
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!sequence.items.length}
                title="The frame under the playhead as a PNG at the export resolution"
                onSelect={exportStill}
              >
                Export frame (PNG) ↓
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      <input
        ref={importInput}
        hidden
        type="file"
        multiple
        accept="video/*,audio/*,image/*"
        onChange={(e) => {
          importFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <input
        ref={relinkInput}
        hidden
        type="file"
        accept="video/*,audio/*,image/*"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) relink(f);
          e.target.value = "";
        }}
      />
      <input
        ref={openInput}
        hidden
        type="file"
        accept=".json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          if (
            (sequence.items.length || sequence.assets.length) &&
            !window.confirm("Open another sequence? Save project first to keep this edit.")
          )
            return;
          void run("Opening project…", async (signal) => {
            if (file.size > 2e6) throw new Error("Project file is too large.");
            const next = parseSequence(JSON.parse(await file.text()));
            signal.throwIfAborted();
            setSequence(next);
            setFiles(new Map());
            void restoreMedia(next.assets);
            setUndo([]);
            setRedo([]);
            setSelected("");
            setSource("");
            setStorageError("");
          });
        }}
      />
      {busy && (
        <div className="seq-status" role="status">
          <span>{busy}</span>
          <button onClick={() => operation.current?.abort()}>Cancel</button>
        </div>
      )}
      {storageError && (
        <p className="seq-error" role="alert">
          {storageError}
        </p>
      )}
      {restoring > 0 ? (
        <p className="seq-notice" role="status">
          Restoring {restoring} media file{restoring === 1 ? "" : "s"} from this browser…
        </p>
      ) : (
        !!missing && (
          <p className="seq-notice">
            {missing} source file{missing === 1 ? "" : "s"} need relinking:{" "}
            {missing === 1 ? "it wasn't" : "they weren't"} kept in this browser (too large, or "Keep
            media after refresh" is off). Media never leaves your device.
          </p>
        )
      )}
      {compact ? (
        <div className="seq-compact">
          <fieldset disabled={!!busy} className="seq-compact-monitor">
            {monitorPane}
          </fieldset>
          <nav className="seq-tabs" aria-label="Workspace">
            {views.map((v) => (
              <button
                key={v.id}
                type="button"
                aria-pressed={v.active}
                aria-label={v.name}
                title={v.name === v.label ? v.title : `${v.name} — ${v.title}`}
                disabled={!!busy && v.panel}
                onClick={v.onClick}
              >
                {v.icon}
                <span>{v.label}</span>
                {v.badge && <small>{v.badge}</small>}
              </button>
            ))}
          </nav>
          <div className="seq-compact-body">
            <div hidden={view !== "timeline"} className="seq-view">
              {timelinePane}
            </div>
            <fieldset hidden={view !== "media"} disabled={!!busy} className="seq-view">
              {binPane}
            </fieldset>
            <fieldset hidden={view !== "source"} disabled={!!busy} className="seq-view">
              {sourcePane}
            </fieldset>
            <fieldset hidden={view !== "inspector"} disabled={!!busy} className="seq-view">
              {inspectorPane}
            </fieldset>
            {panel && (
              <div hidden={view !== "panel"} className="seq-view seq-dock-panel">
                {panelPane}
              </div>
            )}
          </div>
        </div>
      ) : (
        <Group orientation="vertical" className="seq-main" {...mainLayout}>
          <Panel id="upper" defaultSize="58" minSize="25">
            <Group orientation="horizontal" className="seq-upper" {...upperLayout}>
              <Panel id="left" defaultSize="21" minSize="14">
                <fieldset disabled={!!busy} className="seq-pane">
                  <Group orientation="vertical" {...leftLayout}>
                    <Panel id="bin" defaultSize="50" minSize="20">
                      {binPane}
                    </Panel>
                    <Separator className="seq-splitter" />
                    <Panel id="source" defaultSize="50" minSize="20">
                      {sourcePane}
                    </Panel>
                  </Group>
                </fieldset>
              </Panel>
              <Separator className="seq-splitter" />
              <Panel id="centre" minSize="28">
                <fieldset disabled={!!busy} className="seq-pane">
                  {monitorPane}
                </fieldset>
              </Panel>
              <Separator className="seq-splitter" />
              <Panel id="right" defaultSize="27" minSize="18">
                <div className="seq-dock">
                  <div className="seq-dock-body">
                    <fieldset hidden={dockShowsPanel} disabled={!!busy} className="seq-pane">
                      {inspectorPane}
                    </fieldset>
                    {panel && (
                      <div hidden={!dockShowsPanel} className="seq-pane seq-dock-panel">
                        {panelPane}
                      </div>
                    )}
                  </div>
                  <nav className="seq-rail" aria-label="Panels">
                    {views
                      .filter((v) => v.id === "inspector" || v.panel)
                      .map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          aria-pressed={v.active}
                          aria-label={v.name}
                          title={v.name === v.label ? v.title : `${v.name} — ${v.title}`}
                          disabled={!!busy && v.panel}
                          onClick={v.onClick}
                        >
                          {v.icon}
                          <span>{v.label}</span>
                          {v.badge && <small>{v.badge}</small>}
                        </button>
                      ))}
                  </nav>
                </div>
              </Panel>
            </Group>
          </Panel>
          <Separator className="seq-splitter" />
          <Panel id="lower" minSize="22">
            {timelinePane}
          </Panel>
        </Group>
      )}
      {edlOpen && <EdlDialog sequence={sequence} onClose={() => setEdlOpen(false)} />}
      {gifOpen && (
        <GifDialog
          sequence={sequence}
          onClose={() => setGifOpen(false)}
          onExport={(options) => {
            setGifOpen(false);
            exportGifFile(options);
          }}
        />
      )}
      {pasting && copied && (
        <PasteAttributesDialog
          sequence={sequence}
          copied={copied}
          selected={selection}
          onClose={() => setPasting(false)}
          onPaste={(ids, groups, stretch) => {
            let summary = "";
            commit((s) => {
              const r = pasteAttributes(s, copied, ids, groups, stretch);
              summary = pasteSummary(r);
              return r.sequence;
            });
            setPasting(false);
            if (summary) toast.success(summary);
          }}
        />
      )}
    </div>
  );
}
