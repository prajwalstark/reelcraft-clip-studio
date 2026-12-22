import { describe, expect, it } from "vitest";
import {
  DEFAULT_EDL,
  edlTracks,
  flattenTrack,
  reelNames,
  sequenceToEdl,
  timecode,
  trackToEdl,
} from "./edl";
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
/** Add a clip and change it; returns the sequence and the new clip's id. */
function put(s: Sequence, assetId: string, track: TrackId, start: number, patch = {}) {
  const next = addItem(s, assetId, track, start);
  const id = next.items.at(-1)!.id;
  return { s: patchItem(next, id, patch), id };
}
const body = (text: string) => text.split("\r\n");
const opts = { ...DEFAULT_EDL };

describe("EDL timecode", () => {
  it("writes non-drop-frame timecode at 24 and 30 fps", () => {
    expect(timecode(0, 30)).toBe("00:00:00:00");
    expect(timecode(108000 + 45, 30)).toBe("01:00:01:15");
    expect(timecode(24 * 61 + 23, 24)).toBe("00:01:01:23");
  });
});

describe("EDL events", () => {
  it("lists cuts with source and record timecode, sound with picture, stills from zero", () => {
    let s = seq();
    ({ s } = put(s, "a", "V1", 0, { sourceIn: 2, frames: 90 }));
    ({ s } = put(s, "b", "V1", 90, { frames: 60 }));
    ({ s } = put(s, "c", "V1", 300));
    const edl = trackToEdl(s, "V1", opts);
    expect(edl.name).toBe("Untitled_sequence-V1.edl");
    expect(edl.events).toBe(3);
    expect(body(edl.text)).toEqual([
      "TITLE: Untitled sequence V1",
      "FCM: NON-DROP FRAME",
      "",
      "001  AX       AA/V  C        00:00:02:00 00:00:05:00 01:00:00:00 01:00:03:00",
      "* FROM CLIP NAME: a.mp4",
      "* SOURCE FILE: a.mp4",
      "",
      "002  AX       V     C        00:00:00:00 00:00:02:00 01:00:03:00 01:00:05:00",
      "* FROM CLIP NAME: b.mov",
      "* SOURCE FILE: b.mov",
      "",
      "003  AX       V     C        00:00:00:00 00:00:05:00 01:00:10:00 01:00:15:00",
      "* FROM CLIP NAME: card.png",
      "* SOURCE FILE: card.png",
      "",
    ]);
    // From zero, and without the clips' sound.
    const zero = trackToEdl(s, "V1", { ...opts, startHour: 0, sound: false });
    expect(body(zero.text)[3]).toBe(
      "001  AX       V     C        00:00:02:00 00:00:05:00 00:00:00:00 00:00:03:00",
    );
  });

  it("writes a crossfade as a dissolve from the outgoing clip's last source frame", () => {
    let s = seq();
    ({ s } = put(s, "a", "V1", 0));
    const b = put(s, "b", "V1", 300);
    s = crossfade(b.s, b.id, 1);
    expect(flattenTrack(s, "V1").map((g) => [g.from, g.to])).toEqual([
      [0, 270],
      [270, 570],
    ]);
    expect(body(trackToEdl(s, "V1", opts).text).slice(3, 11)).toEqual([
      "001  AX       AA/V  C        00:00:00:00 00:00:09:00 01:00:00:00 01:00:09:00",
      "* FROM CLIP NAME: a.mp4",
      "* SOURCE FILE: a.mp4",
      "",
      "002  AX       AA/V  C        00:00:09:00 00:00:09:00 01:00:09:00 01:00:09:00",
      "002  AX       V     D    030 00:00:00:00 00:00:10:00 01:00:09:00 01:00:19:00",
      "* FROM CLIP NAME: a.mp4",
      "* TO CLIP NAME: b.mov",
    ]);
  });

  it("lists the clip on top where clips overlap, resuming the one underneath", () => {
    let s = seq();
    ({ s } = put(s, "a", "V2", 0));
    ({ s } = put(s, "b", "V2", 60, { frames: 60 }));
    const segs = flattenTrack(s, "V2");
    expect(segs.map((g) => [g.item.assetId, g.from, g.to])).toEqual([
      ["a", 0, 60],
      ["b", 60, 120],
      ["a", 120, 300],
    ]);
    expect(body(trackToEdl(s, "V2", opts).text)[11]).toBe(
      "003  AX       AA/V  C        00:00:04:00 00:00:10:00 01:00:04:00 01:00:10:00",
    );
    expect(sequenceToEdl(s, { ...opts, tracks: ["V2"] }).notes).toContain(
      "Overlapping clips on one track — the one on top is listed where they overlap",
    );
    // A clip entirely under another is left out, and counted.
    // (Same start: the preview draws the higher id on top.)
    const under = put(s, "b", "V2", 150, { frames: 30 });
    const over = put(under.s, "a", "V2", 150, { frames: 60, sourceIn: 1 });
    s = {
      ...over.s,
      items: over.s.items.map((c) =>
        c.id === under.id ? { ...c, id: "u-1" } : c.id === over.id ? { ...c, id: "u-2" } : c,
      ),
    };
    expect(flattenTrack(s, "V2").some((g) => g.item.id === "u-1")).toBe(false);
    expect(sequenceToEdl(s, { ...opts, tracks: ["V2"] }).notes.join("\n")).toMatch(
      /1 clip hidden under another clip on the same track — left out/,
    );
  });

  it("uses AA on audio tracks and V on a muted video track", () => {
    let s = seq();
    ({ s } = put(s, "m", "A1", 30));
    ({ s } = put(s, "a", "V3", 0));
    s = { ...s, tracks: s.tracks.map((t) => (t.id === "V3" ? { ...t, muted: true } : t)) };
    expect(body(trackToEdl(s, "A1", opts).text)[3]).toBe(
      "001  AX       AA    C        00:00:00:00 00:00:10:00 01:00:01:00 01:00:11:00",
    );
    expect(body(trackToEdl(s, "V3", opts).text)[3]).toMatch(/^001 {2}AX {7}V {5}C/);
    expect(edlTracks(s)).toEqual(["V3", "A1"]);
  });

  it("makes unique 8-character reel names from file names", () => {
    const s = seq();
    s.assets = [
      asset("1", "Interview Take 1.mp4", "video", true),
      asset("2", "Interview Take 2.mp4", "video", true),
      asset("3", "ax.mov", "video", true),
      asset("4", "日本.mp4", "video", true),
    ];
    expect([...reelNames(s, "file").values()]).toEqual(["INTERVIE", "INTERVI1", "AX1", "REEL"]);
    expect([...reelNames(s, "ax").values()]).toEqual(["AX", "AX", "AX", "AX"]);
    const one = put(s, "2", "V1", 0);
    expect(body(trackToEdl(one.s, "V1", { ...opts, reels: "file" }).text)[3]).toMatch(
      /^001 {2}INTERVI1 AA\/V/,
    );
  });

  it("adds markers as locators after the event they fall in", () => {
    let s = seq();
    ({ s } = put(s, "a", "V1", 30, { frames: 60 }));
    ({ s } = put(s, "b", "V1", 120, { frames: 30 }));
    s.markers = [
      { id: "m1", frame: 0, name: "Start", color: "purple" },
      { id: "m2", frame: 100, name: "Look\nhere", color: "green" },
      { id: "m3", frame: 500, name: "", color: "orange" },
    ];
    const lines = body(trackToEdl(s, "V1", opts).text);
    expect(lines.filter((l) => l.startsWith("* LOC"))).toEqual([
      "* LOC: 01:00:00:00 MAGENTA Start",
      "* LOC: 01:00:03:10 GREEN   Look here",
      "* LOC: 01:00:16:20 YELLOW  Marker",
    ]);
    expect(lines.indexOf("* LOC: 01:00:00:00 MAGENTA Start")).toBeLessThan(
      lines.findIndex((l) => l.startsWith("002")),
    );
    expect(lines.indexOf("* LOC: 01:00:03:10 GREEN   Look here")).toBeLessThan(
      lines.findIndex((l) => l.startsWith("002")),
    );
    expect(trackToEdl(s, "V1", { ...opts, markers: false }).text).not.toContain("LOC");
  });
});

describe("sequenceToEdl", () => {
  it("makes one file per chosen track with clips, and reports what EDLs can't carry", () => {
    let s = seq();
    ({ s } = put(s, "a", "V1", 0, { volume: 0.5 }));
    const b = put(s, "b", "V1", 300);
    s = addTransition(b.s, b.id, 0.5, { kind: "wipe" });
    s = addTitle(s, 0, { track: "V2" });
    const r = sequenceToEdl(s, { ...opts, tracks: ["V1", "V2", "A1"] });
    expect(r.files.map((f) => f.name)).toEqual(["Untitled_sequence-V1.edl"]);
    expect(r.notes).toEqual([
      "1 clip with volume changes or audio effects",
      "1 wipe, push, slide, iris, zoom or dip transition listed as dissolves",
      "1 title — EDLs list media only (download them as subtitles, or use Export XML)",
    ]);
    expect(() => sequenceToEdl(s, { ...opts, tracks: ["A2"] })).toThrow(/Choose a track/);
  });
});
