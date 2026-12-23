import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, ScanFace, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ASPECTS, type Clip, type Framing } from "@/lib/reelforge/core";
import {
  buildPath,
  centreFor,
  cropWindow,
  keyAt,
  panFor,
  pathAt,
  removeKeyAt,
  setKeyAt,
  type PathResult,
  type ReframeCamera,
  type ReframeFollow,
} from "@/lib/reelforge/reframe";
import type { ReframeAnalysis } from "@/lib/reelforge/reframe-analyse";
import { getState, seek, updateClip, useStore } from "@/lib/reelforge/store";

const label =
  "mb-1 block text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground";
const field =
  "h-8 w-full rounded-md border border-input bg-background/40 px-2 text-xs text-foreground outline-none focus:border-ring";

/** Choices survive tab switches and reloads (per browser, not part of the project). */
function usePref<T extends string>(key: string, fallback: T, allowed: readonly T[]) {
  const [v, setV] = useState<T>(fallback);
  useEffect(() => {
    try {
      const s = localStorage.getItem(`reelforge.reframe.${key}`);
      if (s !== null && (allowed as readonly string[]).includes(s)) setV(s as T);
    } catch {
      /* storage unavailable */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const update = (next: T) => {
    setV(next);
    try {
      localStorage.setItem(`reelforge.reframe.${key}`, next);
    } catch {
      /* storage unavailable */
    }
  };
  return [v, update] as const;
}

/** The last analysis of each clip, so changing the camera style doesn't analyse again. */
const analyses = new Map<
  string,
  { start: number; end: number; follow: ReframeFollow; result: ReframeAnalysis }
>();

const pct = (v: number) => `${Math.round(v * 100)}%`;
function describe(r: PathResult, cuts: number) {
  const c = r.coverage;
  const parts = [
    c.face > 0.005 && `faces ${pct(c.face)}`,
    c.person > 0.005 && `people or animals ${pct(c.person)}`,
    c.object > 0.005 && `objects ${pct(c.object)}`,
    c.interest > 0.005 && `visual interest ${pct(c.interest)}`,
  ].filter(Boolean);
  const keys = `${r.keys.length} keyframe${r.keys.length === 1 ? "" : "s"}`;
  const shots = cuts ? ` · ${cuts} scene cut${cuts === 1 ? "" : "s"}` : "";
  return parts.length
    ? `Followed ${parts.join(", ")} of the time · ${keys}${shots}.`
    : `Nothing stood out, so the crop stays centred · ${keys}${shots}.`;
}

/** The crop window (fractions of the source) for this clip's aspect and zoom. */
function windowOf(framing: Framing, width: number, height: number) {
  const out = ASPECTS[framing.aspect];
  return cropWindow(width, height, out.w, out.h, { ...framing, fit: "fill" });
}

/** Auto-reframe: analyse the clip and keep its subject in the crop, as editable keyframes. */
export function AutoReframe({ clip }: { clip: Clip }) {
  const file = useStore((s) => s.rt.file);
  const source = useStore((s) => s.project.source);
  const time = useStore((s) => s.rt.time);
  const [follow, setFollow] = usePref<ReframeFollow>("follow", "subject", ["subject", "interest"]);
  const [camera, setCamera] = usePref<ReframeCamera>("camera", "calm", ["calm", "responsive"]);
  const [job, setJob] = useState<{ progress: number; detail: string } | null>(null);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const reframe = clip.reframe;
  const keys = reframe?.keys ?? [];
  const at = Math.min(clip.end, Math.max(clip.start, time));
  const here = keyAt(keys, at);
  const prev = [...keys].reverse().find((k) => k.t < at - 1 / 60 && k.t >= clip.start - 0.001);
  const next = keys.find((k) => k.t > at + 1 / 60 && k.t <= clip.end + 0.001);
  const cropped = clip.framing.fit === "fill";
  const room = source ? windowOf(clip.framing, source.width, source.height) : { w: 1, h: 1 };
  const noRoom = room.w >= 0.999 && room.h >= 0.999;

  const apply = (id: string, result: ReframeAnalysis, style: ReframeCamera, how: ReframeFollow) => {
    const cur = getState().project.clips.find((c) => c.id === id);
    if (!cur) return;
    const framing: Framing = { ...cur.framing, fit: "fill" };
    const path = buildPath(
      result.samples,
      result.cuts,
      windowOf(framing, result.width, result.height),
      style,
    );
    updateClip(id, { framing, reframe: { keys: path.keys, follow: how, camera: style } });
    setSummary(describe(path, result.cuts.length));
  };

  const run = async () => {
    if (!file) return;
    const c = new AbortController();
    controller.current = c;
    const { id, start, end } = clip;
    setError("");
    setSummary("");
    setJob({ progress: 0, detail: "Starting…" });
    try {
      const { analyseReframe } = await import("@/lib/reelforge/reframe-analyse");
      const result = await analyseReframe({
        file,
        start,
        end,
        follow,
        signal: c.signal,
        onProgress: (progress, detail) => setJob({ progress, detail }),
      });
      analyses.set(id, { start, end, follow, result });
      apply(id, result, camera, follow);
      toast.success("Auto-reframe applied. Play the clip to check it.");
    } catch (e) {
      if (!c.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (controller.current === c) controller.current = null;
      setJob(null);
    }
  };

  const changeCamera = (style: ReframeCamera) => {
    setCamera(style);
    const last = analyses.get(clip.id);
    // Re-smooth the last analysis of this exact clip; otherwise the style applies next time.
    if (last && reframe && last.start === clip.start && last.end === clip.end)
      apply(clip.id, last.result, style, last.follow);
  };

  return (
    <section
      className="space-y-2 rounded-md border bg-background/30 p-2.5"
      aria-label="Auto-reframe"
    >
      <div className="flex items-center justify-between">
        <span className={label}>Auto-reframe</span>
        {reframe && (
          <span className="text-[10px] text-primary">
            On · {keys.length} key{keys.length === 1 ? "" : "s"}
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className={label}>Follow</span>
          <select
            aria-label="Follow"
            className={field}
            value={follow}
            disabled={!!job}
            onChange={(e) => setFollow(e.target.value as ReframeFollow)}
          >
            <option value="subject">Faces &amp; people</option>
            <option value="interest">Visual interest</option>
          </select>
        </label>
        <label>
          <span className={label}>Camera</span>
          <select
            aria-label="Camera"
            className={field}
            value={camera}
            disabled={!!job}
            onChange={(e) => changeCamera(e.target.value as ReframeCamera)}
          >
            <option value="calm">Calm</option>
            <option value="responsive">Responsive</option>
          </select>
        </label>
      </div>
      {job ? (
        <div className="space-y-2" role="status" aria-live="polite">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="flex items-center gap-1.5 text-foreground/90">
              <Loader2 className="h-3 w-3 animate-spin" />
              {job.detail}
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2"
              onClick={() => controller.current?.abort()}
            >
              <X className="h-3 w-3" />
              Cancel
            </Button>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{ width: `${Math.round(job.progress * 100)}%` }}
            />
          </div>
        </div>
      ) : (
        <Button size="sm" className="w-full" disabled={!file || noRoom} onClick={() => void run()}>
          <ScanFace className="h-3.5 w-3.5" />
          {reframe ? "Analyse again" : "Analyse clip"}
        </Button>
      )}
      {!file && (
        <p className="text-[11px] text-muted-foreground">Re-link the source video to analyse it.</p>
      )}
      {file && noRoom && (
        <p className="text-[11px] text-muted-foreground">
          The whole picture already fits this aspect, so there's nothing to reframe. Zoom in, or
          pick a narrower aspect.
        </p>
      )}
      {error && (
        <p role="alert" className="text-[11px] text-destructive">
          {error}
        </p>
      )}
      {summary && !job && <p className="text-[11px] text-muted-foreground">{summary}</p>}
      {reframe && !cropped && (
        <p className="text-[11px] text-muted-foreground">
          Paused while Fit (bars) is on: choose Fill (crop) to use it.
        </p>
      )}
      {reframe && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              aria-label="Previous keyframe"
              disabled={!prev}
              onClick={() => prev && seek(prev.t)}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </Button>
            <span className="min-w-0 flex-1 text-center text-[11px] text-muted-foreground">
              {here ? `Keyframe at ${here.t.toFixed(2)} s` : "Between keyframes"}
            </span>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              aria-label="Next keyframe"
              disabled={!next}
              onClick={() => next && seek(next.t)}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-1">
            <Button
              size="sm"
              variant="secondary"
              disabled={!here || keys.length < 2}
              onClick={() =>
                updateClip(clip.id, { reframe: { ...reframe, keys: removeKeyAt(keys, at) } })
              }
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete key
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                updateClip(clip.id, { reframe: undefined });
                setSummary("");
              }}
            >
              <X className="h-3.5 w-3.5" />
              Turn off
            </Button>
          </div>
        </div>
      )}
      <p className="text-[10.5px] leading-relaxed text-muted-foreground">
        Runs in this browser; your video is never uploaded. <b>Faces &amp; people</b> uses Google's
        MediaPipe face and object detectors, downloaded once (about 20 MB) and cached.{" "}
        <b>Visual interest</b> needs no download: it follows contrast, detail and motion, for
        products, sport and scenery.
      </p>
    </section>
  );
}

function Slider({
  name,
  value,
  onChange,
}: {
  name: string;
  value: number;
  onChange: (n: number) => void;
}) {
  return (
    <label className="block">
      <div className="flex justify-between">
        <span className={label}>{name}</span>
        <span className="text-[10px] tc text-muted-foreground">{value.toFixed(2)}</span>
      </div>
      <input
        aria-label={name}
        type="range"
        className="w-full accent-[var(--primary)]"
        min={0}
        max={1}
        step={0.01}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

/**
 * Focus X / Y. With auto-reframe on, they show the framing at the playhead and moving them sets
 * a keyframe there; otherwise they set the clip's fixed framing.
 */
export function FocusControls({ clip, set }: { clip: Clip; set: (p: Partial<Framing>) => void }) {
  const time = useStore((s) => s.rt.time);
  const source = useStore((s) => s.project.source);
  const f = clip.framing;
  const keys = clip.reframe?.keys;
  if (!keys?.length || f.fit !== "fill" || !source)
    return (
      <>
        <Slider name="Focus X" value={f.fx} onChange={(n) => set({ fx: n })} />
        <Slider name="Focus Y" value={f.fy} onChange={(n) => set({ fy: n })} />
      </>
    );
  const at = Math.min(clip.end, Math.max(clip.start, time));
  const win = windowOf(f, source.width, source.height);
  const centre = pathAt(keys, at)!;
  const key = (x: number, y: number) =>
    updateClip(
      clip.id,
      { reframe: { ...clip.reframe!, keys: setKeyAt(keys, at, x, y) } },
      `reframe-key-${clip.id}`,
    );
  return (
    <>
      <Slider
        name="Focus X"
        value={panFor(centre.x, win.w)}
        onChange={(n) => key(centreFor(n, win.w), centre.y)}
      />
      <Slider
        name="Focus Y"
        value={panFor(centre.y, win.h)}
        onChange={(n) => key(centre.x, centreFor(n, win.h))}
      />
      <p className="text-[11px] text-muted-foreground">
        Auto-reframe is on: Focus X / Y set a keyframe at the playhead.
      </p>
    </>
  );
}
