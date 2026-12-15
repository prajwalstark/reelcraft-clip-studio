import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  clampMask,
  dragMask,
  type GradeMask,
  type MaskHandle,
  type PictureFrame,
  type Point,
} from "@/lib/reelforge/grading/mask";

/**
 * Edit a grading mask on the monitor: drag inside to move it, the edge handles to resize it,
 * the knob to rotate it (Shift: 15° steps). Arrow keys nudge (Shift: further). Drawn as an SVG
 * in the monitor's own units (`view`), over the picture's placement (`frame`).
 */
export function MaskOverlay({
  view,
  frame,
  mask,
  onChange,
  onDone,
}: {
  view: { width: number; height: number };
  frame: PictureFrame;
  mask: GradeMask;
  /** `gesture` is the same for every update of one drag (one undo step). */
  onChange: (mask: GradeMask, gesture: string) => void;
  onDone: () => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    handle: MaskHandle;
    start: { mask: GradeMask; at: Point };
    gesture: string;
  } | null>(null);
  // Monitor units per CSS pixel, so handles stay the same size on screen.
  const [unit, setUnit] = useState(1);
  useLayoutEffect(() => {
    const el = svg.current;
    if (!el) return;
    const measure = () => setUnit(view.width / Math.max(1, el.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [view.width]);

  const toView = (e: PointerEvent): Point => {
    const el = svg.current!;
    const r = el.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / Math.max(1, r.width)) * view.width,
      y: ((e.clientY - r.top) / Math.max(1, r.height)) * view.height,
    };
  };
  const down = (handle: MaskHandle) => (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    // Keep keyboard control (arrows, Enter/Escape) here after a drag.
    root.current?.focus({ preventScroll: true });
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    drag.current = {
      handle,
      start: { mask, at: toView(e) },
      gesture: `drag:mask-${handle}-${Date.now()}`,
    };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    onChange(dragMask(d.handle, d.start, frame, toView(e), e.shiftKey), d.gesture);
  };
  const up = () => {
    drag.current = null;
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Enter") {
      e.preventDefault();
      onDone();
      return;
    }
    const step = e.shiftKey ? 0.05 : 0.005;
    const dir: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const d = dir[e.key];
    if (!d) return;
    e.preventDefault();
    onChange(
      clampMask({ ...mask, x: mask.x + d[0] * step, y: mask.y + d[1] * step }),
      "mask-nudge",
    );
  };

  const hx = (mask.w * frame.w) / 2;
  const hy = (mask.h * frame.h) / 2;
  const deg = (frame.rad * 180) / Math.PI;
  const place = `translate(${frame.cx} ${frame.cy}) rotate(${deg}) translate(${-frame.w / 2} ${-frame.h / 2}) translate(${mask.x * frame.w} ${mask.y * frame.h}) rotate(${mask.rotation})`;
  const shape = (k: number, props: Record<string, unknown>) =>
    mask.shape === "ellipse" ? (
      <ellipse rx={hx * k} ry={hy * k} {...props} />
    ) : (
      <rect x={-hx * k} y={-hy * k} width={2 * hx * k} height={2 * hy * k} {...props} />
    );
  const line = { fill: "none", vectorEffect: "non-scaling-stroke" } as const;
  const r = 6 * unit;
  const knob = hy + 28 * unit;
  const handle = (h: MaskHandle, x: number, y: number, label: string) => (
    <circle
      key={h}
      cx={x}
      cy={y}
      r={r}
      data-handle={h}
      aria-label={label}
      className="mask-handle"
      onPointerDown={down(h)}
      style={{
        cursor: h === "rotate" ? "grab" : h === "left" || h === "right" ? "ew-resize" : "ns-resize",
      }}
    />
  );
  const f = mask.feather;

  return (
    <div
      ref={root}
      className="mask-overlay"
      tabIndex={0}
      role="application"
      aria-label="Grading mask: drag to move, drag the handles to resize, the knob to rotate. Arrow keys nudge; Enter or Escape when done."
      onKeyDown={key}
    >
      <svg
        ref={svg}
        viewBox={`0 0 ${view.width} ${view.height}`}
        preserveAspectRatio="none"
        onPointerDown={down("move")}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <rect width={view.width} height={view.height} fill="transparent" />
        <g transform={place}>
          {f > 0 && shape(Math.max(0.01, 1 - f), { ...line, className: "mask-soft" })}
          {f > 0 && shape(1 + f, { ...line, className: "mask-soft" })}
          {shape(1, { ...line, className: "mask-edge" })}
          <line x1={0} y1={-hy} x2={0} y2={-knob} className="mask-edge" {...line} />
          <circle r={r * 0.6} className="mask-centre" />
          {handle("left", -hx, 0, "Mask width (left)")}
          {handle("right", hx, 0, "Mask width (right)")}
          {handle("top", 0, -hy, "Mask height (top)")}
          {handle("bottom", 0, hy, "Mask height (bottom)")}
          {handle("rotate", 0, -knob, "Rotate mask")}
        </g>
      </svg>
      <button type="button" className="mask-done" onClick={onDone}>
        Done
      </button>
    </div>
  );
}
