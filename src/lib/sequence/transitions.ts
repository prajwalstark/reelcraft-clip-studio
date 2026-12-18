// Transitions between two clips on one track in Sequence Studio. A transition lives on the
// incoming clip (`Item.transition`), which overlaps the end of the outgoing one by
// `frames`; over that overlap the compositor asks `transitionLook` how to draw each of the
// two, so preview and export match. Sound always crossfades.

/** How the picture changes from the outgoing clip to the incoming one. */
export type TransitionKind =
  "crossfade" | "dip-black" | "dip-white" | "wipe" | "push" | "slide" | "iris" | "zoom";
/** The side the incoming picture arrives from (wipe, push, slide). */
export type Edge = "left" | "right" | "top" | "bottom";

export const TRANSITIONS: { id: TransitionKind; label: string; directional?: true }[] = [
  { id: "crossfade", label: "Cross dissolve" },
  { id: "dip-black", label: "Dip to black" },
  { id: "dip-white", label: "Dip to white" },
  { id: "wipe", label: "Wipe", directional: true },
  { id: "push", label: "Push", directional: true },
  { id: "slide", label: "Slide", directional: true },
  { id: "iris", label: "Iris (round)" },
  { id: "zoom", label: "Cross zoom" },
];
export const EDGES: { id: Edge; label: string }[] = [
  { id: "left", label: "From left" },
  { id: "right", label: "From right" },
  { id: "top", label: "From top" },
  { id: "bottom", label: "From bottom" },
];
export const directional = (k: TransitionKind | undefined) =>
  !!TRANSITIONS.find((t) => t.id === k)?.directional;
export const transitionLabel = (k: TransitionKind | undefined, edge?: Edge) => {
  const t = TRANSITIONS.find((x) => x.id === (k ?? "crossfade"))!;
  return t.directional
    ? `${t.label} ${(EDGES.find((e) => e.id === (edge ?? "left")) ?? EDGES[0]!).label.toLowerCase()}`
    : t.label;
};

/** Validate a stored kind/edge pair; unknown values fall back to a cross dissolve. */
export function readTransitionStyle(x: { kind?: unknown; edge?: unknown }): {
  kind?: TransitionKind;
  edge?: Edge;
} {
  const kind = TRANSITIONS.some((t) => t.id === x.kind) ? (x.kind as TransitionKind) : undefined;
  const edge = EDGES.some((e) => e.id === x.edge) ? (x.edge as Edge) : undefined;
  return {
    ...(kind && kind !== "crossfade" ? { kind } : {}),
    ...(kind && directional(kind) && edge && edge !== "left" ? { edge } : {}),
  };
}

/** Where to draw a clip during a transition, in canvas pixels. */
export interface Look {
  /** Skip drawing this clip on this frame. */
  hidden?: boolean;
  /** Extra opacity, 0..1. */
  alpha: number;
  /** Shift and scale about the frame's centre. */
  dx: number;
  dy: number;
  scale: number;
  /** Only draw inside this region of the frame. */
  clip?: { rect: [number, number, number, number] } | { circle: [number, number, number] };
  /** Cover the clip's own picture with a colour at this opacity (dips). */
  tint?: { color: string; alpha: number };
}
const IDENTITY: Look = { alpha: 1, dx: 0, dy: 0, scale: 1 };

/**
 * How to draw the outgoing (`role` "out") or incoming ("in") clip `t` of the way through a
 * transition (0 = all outgoing, 1 = all incoming) on a `w`×`h` frame. Cross dissolves are
 * handled by the clip's opacity (see `levelAt`), so they draw both clips as they are.
 */
export function transitionLook(
  kind: TransitionKind | undefined,
  edge: Edge | undefined,
  role: "in" | "out",
  t: number,
  w: number,
  h: number,
): Look {
  t = Math.min(1, Math.max(0, t));
  const from = edge ?? "left";
  // Unit vector from the frame towards the side the incoming picture arrives from.
  const sx = from === "left" ? -1 : from === "right" ? 1 : 0;
  const sy = from === "top" ? -1 : from === "bottom" ? 1 : 0;
  switch (kind ?? "crossfade") {
    case "crossfade":
      return IDENTITY;
    case "dip-black":
    case "dip-white": {
      // The outgoing picture fades into the colour over the first half, the incoming one
      // out of it over the second.
      const color = kind === "dip-black" ? "#000" : "#fff";
      if (role === "out")
        return t < 0.5
          ? { ...IDENTITY, tint: { color, alpha: 2 * t } }
          : { ...IDENTITY, hidden: true };
      return t >= 0.5
        ? { ...IDENTITY, tint: { color, alpha: 2 - 2 * t } }
        : { ...IDENTITY, hidden: true };
    }
    case "wipe": {
      if (role === "out") return IDENTITY;
      // The incoming picture is revealed from its edge.
      const rect: [number, number, number, number] =
        from === "left"
          ? [0, 0, t * w, h]
          : from === "right"
            ? [w - t * w, 0, t * w, h]
            : from === "top"
              ? [0, 0, w, t * h]
              : [0, h - t * h, w, t * h];
      return { ...IDENTITY, clip: { rect } };
    }
    case "push":
    case "slide": {
      // The incoming picture moves in from its edge; a push shoves the outgoing one out
      // the other side, a slide moves over it.
      const move = (k: number) => ({ ...IDENTITY, dx: sx * k * w || 0, dy: sy * k * h || 0 });
      if (role === "in") return move(1 - t);
      return kind === "push" ? move(-t) : IDENTITY;
    }
    case "iris":
      return role === "in"
        ? { ...IDENTITY, clip: { circle: [w / 2, h / 2, (t * Math.hypot(w, h)) / 2] } }
        : IDENTITY;
    case "zoom":
      // Both pictures push in through the cut: the outgoing one grows as it fades under the
      // incoming one, which settles from 1.5× to its own size.
      return role === "out"
        ? { ...IDENTITY, scale: 1 + 0.5 * t }
        : { ...IDENTITY, alpha: t, scale: 1.5 - 0.5 * t };
  }
}
