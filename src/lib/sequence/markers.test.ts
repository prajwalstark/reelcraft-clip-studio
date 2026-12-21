import { describe, expect, it } from "vitest";
import { sequenceToFcpXml } from "./fcpxml";
import {
  addMarker,
  adjacentMarker,
  csvCell,
  fullTimecode,
  type Marker,
  mapMarkers,
  markerAt,
  markerRange,
  markersAsCsv,
  markersCovering,
  readMarkers,
  removeMarker,
  updateMarker,
} from "./markers";
import {
  addItem,
  changeFps,
  fresh,
  parseSequence,
  patchItem,
  snapFrame,
  type Sequence,
} from "./model";
import { applyCuts } from "./smartcut";

const LIMIT = 180 * 30;

function seq(): Sequence {
  let s = fresh();
  s.assets = [
    {
      id: "cam",
      name: "cam.mp4",
      kind: "video",
      size: 1,
      lastModified: 1,
      duration: 20,
      origin: 0,
      width: 1920,
      height: 1080,
      hasAudio: true,
      peaks: [],
    },
  ];
  s = addItem(s, "cam", "V1", 0);
  return patchItem(s, s.items[0]!.id, { frames: 300 });
}

const m = (frame: number, extra: Partial<Marker> = {}): Marker => ({
  id: `m${frame}`,
  frame,
  name: `At ${frame}`,
  color: "green",
  ...extra,
});

describe("markers", () => {
  it("are numbered, kept in time order and take the colour of the marker before them", () => {
    const a = addMarker([], 90, LIMIT);
    expect(a.marker).toMatchObject({ frame: 90, name: "Marker 1", color: "green" });
    expect(a.marker.duration).toBeUndefined();
    const b = addMarker(a.markers, 30, LIMIT, { color: "red", name: "Intro" });
    const c = addMarker(b.markers, 60, LIMIT);
    expect(c.markers.map((x) => x.frame)).toEqual([30, 60, 90]);
    // The third marker is "Marker 3", even though the second was renamed.
    expect(c.marker.name).toBe("Marker 3");
    // After deleting one, the number doesn't repeat one still in use.
    expect(addMarker(c.markers.slice(1), 400, LIMIT).marker.name).toBe("Marker 4");
    expect(c.marker.color).toBe("red");
    // Before every marker: the default colour.
    expect(addMarker(c.markers, 5, LIMIT).marker.color).toBe("green");
  });

  it("clamp ranges to the sequence limit and refuse markers past it", () => {
    const r = addMarker([], LIMIT - 10, LIMIT, { duration: 50 });
    expect(r.marker.duration).toBe(10);
    expect(() => addMarker([], LIMIT, LIMIT)).toThrow(/3-minute/);
    const full = Array.from({ length: 200 }, (_, i) => m(i));
    expect(() => addMarker(full, 500, LIMIT)).toThrow(/200 markers/);
    expect(addMarker([], 12.6, LIMIT).marker.frame).toBe(13);
  });

  it("are edited, moved, turned into points and removed", () => {
    const list = [m(10), m(40, { duration: 20, comment: "Chorus" })];
    let next = updateMarker(list, "m40", { frame: 5, color: "blue" }, LIMIT);
    expect(next.map((x) => [x.id, x.frame])).toEqual([
      ["m40", 5],
      ["m10", 10],
    ]);
    expect(next[0]).toMatchObject({ color: "blue", duration: 20, comment: "Chorus" });
    next = updateMarker(next, "m40", { duration: 0, comment: "" }, LIMIT);
    expect(next[0]!.duration).toBeUndefined();
    expect(next[0]!.comment).toBeUndefined();
    expect(updateMarker(list, "m10", { name: "x".repeat(500) }, LIMIT)[0]!.name).toHaveLength(120);
    expect(removeMarker(list, "m10").map((x) => x.id)).toEqual(["m40"]);
  });

  it("find the marker on a frame, the ones covering it, and the next and previous", () => {
    const list = [m(10), m(40, { duration: 20 }), m(90)];
    expect(markerAt(list, 40)?.id).toBe("m40");
    expect(markerAt(list, 41)).toBeUndefined();
    expect(markersCovering(list, 59).map((x) => x.id)).toEqual(["m40"]);
    expect(markersCovering(list, 60)).toEqual([]);
    expect(markersCovering(list, 10).map((x) => x.id)).toEqual(["m10"]);
    expect(adjacentMarker(list, 40, 1)?.id).toBe("m90");
    expect(adjacentMarker(list, 40, -1)?.id).toBe("m10");
    expect(adjacentMarker(list, 90, 1)).toBeUndefined();
    expect(adjacentMarker(list, 10, -1)).toBeUndefined();
  });

  it("give a range marker's In and Out (Out inclusive); points have none", () => {
    expect(markerRange(m(40, { duration: 20 }))).toEqual({ markIn: 40, markOut: 59 });
    expect(markerRange(m(40))).toBeNull();
  });

  it("move through a remapping with both ends, shrinking or collapsing ranges", () => {
    // Remove frames 60–120.
    const map = (f: number) => (f >= 120 ? f - 60 : f > 60 ? 60 : f);
    const out = mapMarkers(
      [m(30, { duration: 60 }), m(70, { duration: 30 }), m(150, { duration: 10 })],
      map,
    )!;
    expect(out.map((x) => [x.frame, x.duration])).toEqual([
      [30, 30],
      [60, undefined],
      [90, 10],
    ]);
    expect(mapMarkers(undefined, map)).toBeUndefined();
  });

  it("are sanitized when loaded", () => {
    const read = readMarkers(
      [
        m(10, { color: "pink" as never, comment: 5 as never }),
        m(10), // duplicate id
        { ...m(20), frame: -1 },
        { ...m(30), frame: 1.5 },
        { ...m(40), duration: -3 },
        { ...m(50), name: 7 },
        { ...m(60), frame: LIMIT },
        m(LIMIT - 5, { duration: 100 }),
        "junk",
      ],
      LIMIT,
    )!;
    expect(read.map((x) => [x.id, x.color, x.duration])).toEqual([
      ["m10", "green", undefined],
      [`m${LIMIT - 5}`, "green", 5],
    ]);
    expect(read[0]!.comment).toBeUndefined();
    expect(readMarkers("nope", LIMIT)).toBeUndefined();
    expect(readMarkers([], LIMIT)).toBeUndefined();
  });

  it("export as CSV with timecodes, escaping and formula protection", () => {
    expect(fullTimecode(30 * 61 + 5, 30)).toBe("00:01:01:05");
    expect(csvCell('Say "hi", then')).toBe('"Say ""hi"", then"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-3 dB")).toBe("'-3 dB");
    const csv = markersAsCsv(
      [
        m(45, { name: "Chorus", duration: 90, comment: "Loud\nbit", color: "red" }),
        m(15, { name: "Intro" }),
      ],
      30,
    );
    expect(csv.split("\r\n")).toEqual([
      "Marker Name,Description,In,Out,Duration,Color",
      "Intro,,00:00:00:15,00:00:00:15,00:00:00:00,Green",
      'Chorus,"Loud\nbit",00:00:01:15,00:00:04:14,00:00:03:00,Red',
      "",
    ]);
  });

  it("are saved with the sequence, scaled by a frame-rate change and snapped to", () => {
    const s: Sequence = {
      ...seq(),
      markers: [m(90, { duration: 30, color: "cyan", comment: "Beat" }), m(200)],
    };
    const back = parseSequence(JSON.parse(JSON.stringify(s)));
    expect(back.markers).toEqual(s.markers);
    const at24 = changeFps(s, 24);
    expect(at24.markers!.map((x) => [x.frame, x.duration])).toEqual([
      [72, 24],
      [160, undefined],
    ]);
    // Clip edges and marker frames (both ends of a range) are snap points.
    expect(snapFrame(s, 118)).toBe(120);
    expect(snapFrame(s, 202)).toBe(200);
    expect(snapFrame({ ...s, markers: undefined }, 202)).toBe(202);
  });

  it("move with the timeline when smart cut removes footage", () => {
    const s: Sequence = { ...seq(), markers: [m(30), m(150, { duration: 60 })] };
    // Cut 2–4 s (frames 60–120): the range marker moves up by 2 s.
    const cut = applyCuts(s, s.items[0]!.id, [{ start: 2, end: 4 }]).sequence;
    expect(cut.markers!.map((x) => [x.frame, x.duration])).toEqual([
      [30, undefined],
      [90, 60],
    ]);
  });

  it("export to Premiere/Resolve XML with their name, comment and range", () => {
    const s: Sequence = {
      ...seq(),
      markers: [
        m(45, { name: "Chorus", duration: 30, comment: "Loud\nbit", color: "red" }),
        m(10, { name: "Intro" }),
      ],
    };
    const r = sequenceToFcpXml(s);
    const doc = new DOMParser().parseFromString(r.xml, "application/xml");
    const rows = [...doc.querySelectorAll("sequence > marker")].map((x) =>
      ["name", "comment", "in", "out"].map((t) => x.querySelector(t)!.textContent),
    );
    expect(rows).toEqual([
      ["Intro", "", "10", "-1"],
      ["Chorus", "Loud / bit", "45", "75"],
    ]);
    expect(r.notes.join("\n")).toMatch(/Marker colours/);
  });
});
