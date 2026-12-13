import { describe, expect, it } from "vitest";
import { sequenceToFcpXml } from "./fcpxml";
import { addItem, changeFps, fresh, parseSequence, patchItem, type Sequence } from "./model";
import {
  addNote,
  adjacentNote,
  mapNotes,
  notesAsText,
  notesAt,
  readNotes,
  removeNote,
  timecode,
  updateNote,
} from "./notes";
import { applyCuts } from "./smartcut";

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

describe("notes", () => {
  it("are added in time order, edited, ticked off and removed", () => {
    const first = addNote([], 90, "Cut the pause");
    const a = first.note;
    let notes = first.notes;
    ({ notes } = addNote(notes, 30, "Lower third too big"));
    expect(notes.map((n) => n.frame)).toEqual([30, 90]);
    notes = updateNote(notes, a.id, { done: true, text: "x".repeat(2000) });
    expect(notes[1]).toMatchObject({ done: true });
    expect(notes[1]!.text).toHaveLength(1000);
    notes = updateNote(notes, a.id, { done: false, frame: 10.4 });
    expect(notes[0]).toEqual({ id: a.id, frame: 10, text: "x".repeat(1000) }); // no stray done
    expect(removeNote(notes, a.id).map((n) => n.text)).toEqual(["Lower third too big"]);
    expect(() =>
      addNote(
        Array.from({ length: 200 }, (_, i) => ({ id: `${i}`, frame: i, text: "" })),
        0,
      ),
    ).toThrow(/200 notes/);
  });
  it("navigate, show at their moment, and read safely from a file", () => {
    const notes = [
      { id: "a", frame: 30, text: "one" },
      { id: "b", frame: 90, text: "two", done: true },
      { id: "c", frame: 150, text: "three" },
    ];
    expect(adjacentNote(notes, 90, -1)?.id).toBe("a");
    expect(adjacentNote(notes, 90, 1)?.id).toBe("c");
    expect(adjacentNote(notes, 150, 1)).toBeUndefined();
    expect(notesAt(notes, 40, 60).map((n) => n.id)).toEqual(["a"]);
    expect(notesAt(notes, 100, 60)).toEqual([]); // b is done
    expect(notesAt(notes, 29, 60)).toEqual([]);
    expect(
      readNotes([
        { id: "a", frame: 5, text: "ok", done: true },
        { id: "a", frame: 6, text: "dupe id" },
        { id: "b", frame: -1, text: "bad frame" },
        { id: "c", frame: 1.5, text: "bad frame" },
        { id: "d", frame: 2, text: 3 },
        "junk",
      ]),
    ).toEqual([{ id: "a", frame: 5, text: "ok", done: true }]);
    expect(readNotes([])).toBeUndefined();
    expect(readNotes({})).toBeUndefined();
  });
  it("format timecodes and a plain-text review list", () => {
    expect(timecode(0, 30)).toBe("00:00:00");
    expect(timecode(30 * 75 + 12, 30)).toBe("01:15:12");
    expect(timecode(24 * 3725, 24)).toBe("1:02:05:00");
    expect(
      notesAsText(
        "Talk",
        [
          { id: "b", frame: 90, text: "Zoom in\nslower", done: true },
          { id: "a", frame: 30, text: "Cut" },
        ],
        30,
      ),
    ).toBe("Notes — Talk\n00:01:00  Cut\n00:03:00  [done] Zoom in / slower\n");
  });
});

describe("notes in the sequence", () => {
  it("save and load, follow a frame-rate change and move with Smart cut", () => {
    let s = seq();
    s = { ...s, notes: addNote(addNote([], 30, "early").notes, 150, "late").notes };
    const back = parseSequence(JSON.parse(JSON.stringify(s)));
    expect(back.notes?.map((n) => [n.frame, n.text])).toEqual([
      [30, "early"],
      [150, "late"],
    ]);
    expect(changeFps(s, 24).notes?.map((n) => n.frame)).toEqual([24, 120]);
    // Cut 2–4 s (frames 60–120): the later note moves up by 2 s.
    const cut = applyCuts(s, s.items[0]!.id, [{ start: 2, end: 4 }]).sequence;
    expect(cut.notes?.map((n) => n.frame)).toEqual([30, 90]);
    // A note inside a cut lands where the cut was.
    expect(
      mapNotes([{ id: "x", frame: 80, text: "" }], (f) => (f >= 60 && f < 120 ? 60 : f))![0]!.frame,
    ).toBe(60);
  });
  it("export to Premiere/Resolve as point markers", () => {
    const s = {
      ...seq(),
      notes: [{ id: "n", frame: 45, text: "Cut the pause\nhere", done: true }],
    };
    const doc = new DOMParser().parseFromString(sequenceToFcpXml(s).xml, "application/xml");
    const m = doc.querySelector("sequence > marker")!;
    expect(m.querySelector("name")!.textContent).toBe("✓ Cut the pause");
    expect(m.querySelector("comment")!.textContent).toBe("Note: Cut the pause / here");
    expect([m.querySelector("in")!.textContent, m.querySelector("out")!.textContent]).toEqual([
      "45",
      "-1",
    ]);
  });
});
