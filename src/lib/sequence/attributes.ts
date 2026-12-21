// Copy / paste attributes for Sequence Studio (like Premiere's Paste Attributes): copy one
// clip, then apply chosen groups of its settings — with their keyframes — to other clips.
import { type Keyframe, type Keyframes, type Prop } from "./keyframes";
import { type Item, type Sequence, assetOf, patchItem, trackOf, videoTrack } from "./model";
import { type Title, readTitle } from "./titles";

export type AttrGroup =
  | "transform"
  | "crop"
  | "opacity"
  | "fit"
  | "fades"
  | "volume"
  | "audioFx"
  | "grade"
  | "look"
  | "effects"
  | "blend"
  | "key"
  | "titleStyle"
  | "titleAnim";

/** A copied clip: a snapshot, so it still works if the source is edited or deleted. */
export interface Copied {
  item: Item;
  name: string;
  /** Frame rate when copied (keyframe offsets are in frames). */
  fps: number;
}

const visual = (c: Item) => videoTrack(c.track);
const media = (c: Item) => !c.title;
/** Each group: what it copies, and which clips can take it. */
export const GROUPS: {
  id: AttrGroup;
  label: string;
  hint: string;
  props: Prop[];
  /** Can this clip give or take the group? */
  fits: (c: Item, s: Sequence) => boolean;
}[] = [
  {
    id: "transform",
    label: "Position, scale & rotation",
    hint: "with their keyframes",
    props: ["x", "y", "scale", "rotation"],
    fits: visual,
  },
  {
    id: "crop",
    label: "Crop",
    hint: "with keyframes",
    props: ["cropLeft", "cropRight", "cropTop", "cropBottom"],
    fits: visual,
  },
  { id: "opacity", label: "Opacity", hint: "with keyframes", props: ["opacity"], fits: visual },
  {
    id: "fit",
    label: "Fit",
    hint: "contain / fill",
    props: [],
    fits: (c) => visual(c) && media(c),
  },
  { id: "fades", label: "Fade in & out", hint: "lengths in frames", props: [], fits: () => true },
  {
    id: "volume",
    label: "Volume",
    hint: "with keyframes",
    props: ["volume"],
    fits: (c, s) => media(c) && assetOf(s, c).hasAudio,
  },
  {
    id: "audioFx",
    label: "Audio effects",
    hint: "EQ, noise gate & compressor",
    props: [],
    fits: (c, s) => media(c) && assetOf(s, c).hasAudio,
  },
  {
    id: "grade",
    label: "Colour wheels & curves",
    hint: "",
    props: [],
    fits: (c) => visual(c) && media(c),
  },
  {
    id: "look",
    label: "Look (LUT / CDL)",
    hint: "",
    props: [],
    fits: (c) => visual(c) && media(c),
  },
  {
    id: "effects",
    label: "Blur, sharpen & vignette",
    hint: "with keyframes",
    props: ["blur", "sharpen", "vignette"],
    fits: visual,
  },
  { id: "blend", label: "Blend mode", hint: "", props: [], fits: visual },
  {
    id: "key",
    label: "Green / blue screen key",
    hint: "",
    props: [],
    fits: (c) => visual(c) && media(c),
  },
  {
    id: "titleStyle",
    label: "Title style",
    hint: "font, size, colours, outline, box — not the words",
    props: [],
    fits: (c) => !!c.title,
  },
  {
    id: "titleAnim",
    label: "Title animation",
    hint: "In and Out",
    props: [],
    fits: (c) => !!c.title,
  },
];
export const groupOf = (id: AttrGroup) => GROUPS.find((g) => g.id === id)!;

/** Groups the copied clip can give. */
export const copyableGroups = (s: Sequence, from: Item) =>
  GROUPS.filter((g) => g.fits(from, s)).map((g) => g.id);

const TITLE_OWN = ["text", "wordTimes", "caption", "animIn", "animOut"] as const;
/** A title's look without its words, timings or animation. */
const titleStyle = (t: Title): Partial<Title> => {
  const out: Record<string, unknown> = { ...t };
  for (const k of TITLE_OWN) delete out[k];
  return out as Partial<Title>;
};

/** Keyframes re-timed for a clip of another length (or frame rate). */
function retime(list: Keyframe[], ratio: number): Keyframe[] {
  return ratio === 1
    ? list.map((k) => ({ ...k }))
    : list.map((k) => ({ ...k, f: Math.round(k.f * ratio) }));
}

/** The patch that gives `to` the chosen groups of `from`. */
export function attributesPatch(
  from: Item,
  to: Item,
  groups: AttrGroup[],
  opts: { stretch: boolean; ratio: number },
): Partial<Item> {
  const patch: Partial<Item> = {};
  const keys: Keyframes = { ...to.keys };
  // Stretch maps the source clip's length onto the target's; otherwise keep frame timing
  // (only adjusted if the frame rate changed since copying).
  const ratio = opts.stretch ? (to.frames / from.frames) * opts.ratio : opts.ratio;
  for (const id of groups) {
    const g = groupOf(id);
    for (const p of g.props) {
      (patch as Record<string, unknown>)[p] = from[p] ?? 0;
      const list = from.keys?.[p];
      if (list?.length) keys[p] = retime(list, ratio);
      else delete keys[p];
    }
    if (id === "fit") patch.fit = from.fit;
    if (id === "fades") {
      patch.fadeIn = Math.round(from.fadeIn * opts.ratio);
      patch.fadeOut = Math.round(from.fadeOut * opts.ratio);
    }
    if (id === "grade")
      patch.colorGrade = from.colorGrade ? structuredClone(from.colorGrade) : undefined;
    if (id === "look") patch.grade = from.grade ? { ...from.grade } : undefined;
    if (id === "blend") patch.blend = from.blend;
    if (id === "audioFx") patch.audioFx = from.audioFx ? structuredClone(from.audioFx) : undefined;
    if (id === "key") patch.key = from.key ? { ...from.key } : undefined;
    if (to.title && from.title) {
      if (id === "titleStyle")
        patch.title = readTitle({ ...(patch.title ?? to.title), ...titleStyle(from.title) })!;
      if (id === "titleAnim")
        patch.title = readTitle({
          ...(patch.title ?? to.title),
          animIn: from.title.animIn,
          animOut: from.title.animOut,
        })!;
    }
  }
  if (groups.some((id) => groupOf(id).props.length)) patch.keys = keys;
  return patch;
}

export type Targets = "selected" | "track" | "video";
/** Which clips a paste goes to. */
export function targetIds(s: Sequence, from: Item | undefined, scope: Targets, selected: string[]) {
  if (scope === "selected") return selected;
  if (scope === "track")
    return s.items.filter((c) => from && c.track === from.track).map((c) => c.id);
  return s.items.filter((c) => videoTrack(c.track)).map((c) => c.id);
}

/**
 * Paste `groups` from the copied clip onto `ids`. Each clip only takes the groups that suit
 * it (e.g. a title takes title style, a video doesn't); locked clips and the source itself are
 * skipped. Returns the new sequence and what happened, for one undoable edit.
 */
export function pasteAttributes(
  s: Sequence,
  copied: Copied,
  ids: string[],
  groups: AttrGroup[],
  stretch = false,
) {
  const ratio = s.fps / copied.fps;
  let next = s;
  let changed = 0,
    locked = 0,
    unsuited = 0;
  for (const id of new Set(ids)) {
    const to = next.items.find((c) => c.id === id);
    if (!to || to.id === copied.item.id) continue;
    if (trackOf(next, to.track).locked) {
      locked++;
      continue;
    }
    const usable = groups.filter(
      (g) => groupOf(g).fits(to, next) && groupOf(g).fits(copied.item, s),
    );
    if (!usable.length) {
      unsuited++;
      continue;
    }
    next = patchItem(next, to.id, attributesPatch(copied.item, to, usable, { stretch, ratio }));
    changed++;
  }
  return { sequence: next, changed, locked, unsuited };
}

/** One line for a toast: what a paste did. */
export function pasteSummary(r: { changed: number; locked: number; unsuited: number }) {
  const parts = [`Pasted to ${r.changed} clip${r.changed === 1 ? "" : "s"}`];
  if (r.locked) parts.push(`${r.locked} on locked tracks skipped`);
  if (r.unsuited) parts.push(`${r.unsuited} that can't take these settings skipped`);
  return parts.join(" · ") + ".";
}
