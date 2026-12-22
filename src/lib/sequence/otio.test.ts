import { describe, expect, it } from "vitest";
import { addMarker } from "./markers";
import {
  type Asset,
  type Sequence,
  type TrackId,
  addItem,
  addTitle,
  addTransition,
  crossfade,
  fresh,
  patchItem,
} from "./model";
import { addNote } from "./notes";
import { NOTE_COLOR, TITLE_COLOR, sequenceToOtio } from "./otio";

const asset = (id: string, name: string, kind: Asset["kind"], hasAudio: boolean): Asset => ({
  id,
  name,
  kind,
  size: 1,
  lastModified: 1,
  duration: 10,
  origin: 0,
  width: 1920,
  height: 1080,
  hasAudio,
  peaks: [],
});
function seq(): Sequence {
  const s = fresh();
  s.assets = [
    asset("a", "a.mp4", "video", true),
    asset("b", "b.mov", "video", false),
    asset("c", "card.png", "image", false),
    asset("m", "music.wav", "audio", true),
  ];
  return s;
}
function put(s: Sequence, assetId: string, track: TrackId, start: number, patch = {}) {
  const next = addItem(s, assetId, track, start);
  const id = next.items.at(-1)!.id;
  return { s: patchItem(next, id, patch), id };
}

type Time = { rate: number; value: number };
type Range = { start_time: Time; duration: Time };
/** The parts of OTIO's JSON the tests read. */
interface Node {
  OTIO_SCHEMA: string;
  name?: string;
  kind?: string;
  enabled?: boolean;
  metadata?: unknown;
  children?: Node[];
  markers?: Node[];
  tracks?: Node;
  global_start_time?: unknown;
  source_range?: Range | null;
  media_reference?: Node;
  available_range?: Range | null;
  target_url?: string;
  in_offset?: Time;
  out_offset?: Time;
  transition_type?: string;
  marked_range?: Range;
  color?: string;
  comment?: string;
}
const parse = (s: Sequence) => JSON.parse(sequenceToOtio(s).json) as Node;
const stack = (t: Node) => t.tracks as Node & { children: Node[]; markers: Node[] };
const track = (t: Node, name: string) => stack(t).children.find((x) => x.name === name)!;
const children = (n: Node) => n.children as Node[];
/** A track as [schema, name, source start, duration] rows, transitions as [schema, in, out]. */
const rows = (n: Node) =>
  children(n).map((c) =>
    c.OTIO_SCHEMA === "Transition.1"
      ? [c.OTIO_SCHEMA, (c.in_offset as Time).value, (c.out_offset as Time).value]
      : [
          c.OTIO_SCHEMA,
          c.name,
          (c.source_range as Range).start_time.value,
          (c.source_range as Range).duration.value,
        ],
  );

describe("OpenTimelineIO export", () => {
  it("writes a Timeline with tracks bottom to top, gaps and source ranges", () => {
    let s = seq();
    s.name = "My cut";
    ({ s } = put(s, "a", "V1", 30, { sourceIn: 2, frames: 90 }));
    ({ s } = put(s, "c", "V2", 0, { frames: 45 }));
    ({ s } = put(s, "m", "A1", 15, { sourceIn: 1, frames: 60 }));
    const t = parse(s);
    expect(t.OTIO_SCHEMA).toBe("Timeline.1");
    expect(t.name).toBe("My cut");
    expect(t.global_start_time).toEqual({ OTIO_SCHEMA: "RationalTime.1", rate: 30, value: 0 });
    expect(stack(t).children.map((x) => [x.name, x.kind])).toEqual([
      ["V1", "Video"],
      ["V2", "Video"],
      ["V1 sound", "Audio"],
      ["A1", "Audio"],
    ]);
    expect(rows(track(t, "V1"))).toEqual([
      ["Gap.1", "", 0, 30],
      ["Clip.1", "a.mp4", 60, 90],
    ]);
    expect(rows(track(t, "V1 sound"))).toEqual(rows(track(t, "V1")));
    expect(rows(track(t, "A1"))).toEqual([
      ["Gap.1", "", 0, 15],
      ["Clip.1", "music.wav", 30, 60],
    ]);
    const clip = children(track(t, "V1"))[1]!;
    const ref = clip.media_reference as Node;
    expect(ref.OTIO_SCHEMA).toBe("ExternalReference.1");
    expect(ref.target_url).toBe("a.mp4");
    expect((ref.available_range as Range).duration.value).toBe(300);
    // A still has no length of its own.
    const still = children(track(t, "V2"))[0]!;
    expect((still.media_reference as Node).available_range).toBeNull();
    expect(clip.metadata).toEqual({ reelcraft: { track: "V1", opacity: 1 } });
  });

  it("cuts crossfades where the incoming clip starts and dissolves into its handle", () => {
    let s = seq();
    ({ s } = put(s, "a", "V1", 0));
    const b = put(s, "b", "V1", 300);
    s = crossfade(b.s, b.id, 1);
    const t = parse(s);
    expect(rows(track(t, "V1"))).toEqual([
      ["Clip.1", "a.mp4", 0, 270],
      ["Transition.1", 0, 30],
      ["Clip.1", "b.mov", 0, 300],
    ]);
    expect(children(track(t, "V1"))[1]).toMatchObject({
      transition_type: "SMPTE_Dissolve",
      name: "Cross dissolve",
    });
    // b.mov has no sound, so a.mp4's sound has nothing to dissolve into and plays to its end.
    expect(rows(track(t, "V1 sound"))).toEqual([["Clip.1", "a.mp4", 0, 300]]);
  });

  it("names styled transitions and lists them as dissolves", () => {
    let s = seq();
    ({ s } = put(s, "a", "V1", 0));
    const b = put(s, "b", "V1", 300);
    s = addTransition(b.s, b.id, 0.5, { kind: "dip-black" });
    const r = sequenceToOtio(s);
    const tr = children(track(JSON.parse(r.json) as Node, "V1"))[1]!;
    expect(tr).toMatchObject({
      name: "dip-black",
      transition_type: "SMPTE_Dissolve",
      metadata: { reelcraft: { kind: "dip-black" } },
    });
    expect(r.notes.join("\n")).toMatch(
      /1 dip, wipe, push, slide, iris or zoom transition exported/,
    );
  });

  it("puts overlapping clips on extra tracks and disables hidden or unheard tracks", () => {
    let s = seq();
    ({ s } = put(s, "b", "V1", 0, { frames: 100 }));
    ({ s } = put(s, "b", "V1", 50, { frames: 100 }));
    ({ s } = put(s, "m", "A2", 0, { frames: 30 }));
    s.tracks = s.tracks.map((t) =>
      t.id === "V1"
        ? { ...t, hidden: true, locked: true }
        : t.id === "A2"
          ? { ...t, muted: true }
          : t,
    );
    const t = parse(s);
    expect(stack(t).children.map((x) => [x.name, x.enabled])).toEqual([
      ["V1", false],
      ["V1 (2)", false],
      ["A2", false],
    ]);
    expect(rows(track(t, "V1 (2)"))).toEqual([
      ["Gap.1", "", 0, 50],
      ["Clip.1", "b.mov", 0, 100],
    ]);
    expect(track(t, "V1").metadata).toEqual({ reelcraft: { track: "V1", locked: true } });
  });

  it("keeps markers with their colours, and adds titles and notes as markers", () => {
    let s = seq();
    ({ s } = put(s, "a", "V1", 0));
    s = addTitle(s, 60, { track: "V2", title: { text: "Hello\nworld" } });
    s.markers = addMarker([], 90, 5400, { duration: 15 }).markers.map((m) => ({
      ...m,
      name: "Chorus",
      color: "purple" as const,
      comment: "big",
    }));
    s.notes = addNote([], 12, "Fix the pause").notes;
    const r = sequenceToOtio(s);
    const markers = stack(JSON.parse(r.json) as Node).markers;
    expect(
      markers.map((m) => [
        m.OTIO_SCHEMA,
        m.name,
        m.color,
        (m.marked_range as Range).start_time.value,
        (m.marked_range as Range).duration.value,
        m.comment,
      ]),
    ).toEqual([
      ["Marker.2", "Chorus", "PURPLE", 90, 15, "big"],
      ["Marker.2", "Hello", TITLE_COLOR, 60, 150, "Title (V2): Hello / world"],
      ["Marker.2", "Fix the pause", NOTE_COLOR, 12, 0, "Note: Fix the pause"],
    ]);
    // Titles aren't clips.
    expect(r.clips).toBe(1);
    expect(r.notes.join("\n")).toMatch(/1 title exported as markers/);
  });

  it("lists what OTIO can't carry", () => {
    let s = seq();
    ({ s } = put(s, "a", "V1", 0, { volume: 0.5, scale: 1.2, fadeIn: 10 }));
    s.tracks = s.tracks.map((t) => (t.id === "A1" ? { ...t, gain: -6 } : t));
    s.outputGain = 2;
    const notes = sequenceToOtio(s).notes.join("\n");
    expect(notes).toMatch(/1 clip with opacity or volume changes/);
    expect(notes).toMatch(/1 clip with position, scale or rotation changes/);
    expect(notes).toMatch(/1 clip with fades in\/out/);
    expect(notes).toMatch(/A1 -6\.0 dB/);
    expect(notes).toMatch(/Output gain of \+2\.0 dB/);
  });

  it("writes an empty timeline when nothing is placed", () => {
    const r = sequenceToOtio(seq());
    expect(r.tracks).toBe(0);
    expect(stack(JSON.parse(r.json) as Node).children).toEqual([]);
  });
});
