import { describe, expect, it } from "vitest";
import { lanes, sequenceToFcpXml } from "./fcpxml";
import {
  addItem,
  addTitle,
  addTransition,
  crossfade,
  fresh,
  patchItem,
  type Sequence,
} from "./model";

function project(): Sequence {
  let s = fresh();
  s.name = "Talk & <cut>";
  s.assets = [
    {
      id: "cam",
      name: "A roll & co.mp4",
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
    {
      id: "logo",
      name: "logo.png",
      kind: "image",
      size: 1,
      lastModified: 1,
      duration: 5,
      origin: 0,
      width: 512,
      height: 512,
      hasAudio: false,
      peaks: [],
    },
    {
      id: "music",
      name: "music.mp3",
      kind: "audio",
      size: 1,
      lastModified: 1,
      duration: 60,
      origin: 0,
      width: 0,
      height: 0,
      hasAudio: true,
      peaks: [],
    },
  ];
  s = addItem(s, "cam", "V1", 0);
  s = patchItem(s, s.items[0]!.id, { frames: 90 }); // 0–90
  s = addItem(s, "cam", "V1", 90);
  s = patchItem(s, s.items[1]!.id, { frames: 90, sourceIn: 5 }); // 90–180 from 5 s
  s = crossfade(s, s.items[1]!.id, 0.5); // overlap 15 frames: second clip now 75–165
  s = addItem(s, "cam", "V1", 200);
  s = patchItem(s, s.items[2]!.id, { frames: 30, sourceIn: 12, volume: 0.5 });
  s = addItem(s, "logo", "V2", 10); // 10–160
  s = addItem(s, "logo", "V2", 100); // overlaps the first logo → second lane
  s = patchItem(s, s.items[4]!.id, { opacity: 0.4, scale: 0.5, frames: 100 }); // 100–200
  s = addItem(s, "music", "A1", 0);
  s = patchItem(s, s.items[5]!.id, { frames: 230 });
  s.tracks = s.tracks.map((t) => (t.id === "A1" ? { ...t, muted: true } : t));
  return addTitle(s, 30, { track: "V3", title: { text: "Hello <world>\nsecond line" } });
}
const parse = (xml: string) => new DOMParser().parseFromString(xml, "application/xml");
const kids = (el: Element, name: string) =>
  Array.from(el.children).filter((c) => c.tagName === name);
const text = (el: Element, name: string) => el.querySelector(`:scope > ${name}`)?.textContent;

describe("sequenceToFcpXml", () => {
  it("writes well-formed xmeml with the sequence's frame rate and size", () => {
    const { xml } = sequenceToFcpXml(project(), 1080);
    const doc = parse(xml);
    expect(doc.querySelector("parsererror")).toBeNull();
    const seq = doc.querySelector("xmeml > sequence")!;
    expect(text(seq, "name")).toBe("Talk & <cut>");
    expect(seq.querySelector(":scope > rate > timebase")!.textContent).toBe("30");
    const fmt = seq.querySelector("media > video > format > samplecharacteristics")!;
    expect([text(fmt, "width"), text(fmt, "height")]).toEqual(["1920", "1080"]);
    expect(text(seq, "duration")).toBe("230");
  });
  it("writes crossfades as centred dissolves with -1 on the joined edges", () => {
    const doc = parse(sequenceToFcpXml(project()).xml);
    const v1 = doc.querySelectorAll("media > video > track")[0]!;
    const items = Array.from(v1.children).filter(
      (c) => c.tagName !== "enabled" && c.tagName !== "locked",
    );
    expect(items.map((c) => c.tagName)).toEqual([
      "clipitem",
      "transitionitem",
      "clipitem",
      "clipitem",
    ]);
    const [a, t, b, c] = items as Element[];
    expect(["start", "end", "in", "out"].map((k) => text(a!, k))).toEqual(["0", "-1", "0", "90"]);
    expect(["start", "end", "alignment"].map((k) => text(t!, k))).toEqual(["75", "90", "center"]);
    expect(t!.querySelector("effect > name")!.textContent).toBe("Cross Dissolve");
    expect(["start", "end", "in", "out"].map((k) => text(b!, k))).toEqual([
      "-1",
      "165",
      "150",
      "240",
    ]);
    expect(["start", "end", "in", "out"].map((k) => text(c!, k))).toEqual([
      "200",
      "230",
      "360",
      "390",
    ]);
  });
  it("writes dips as Dip to Color and reports styles that become dissolves", () => {
    let s = project();
    s = addTransition(s, s.items[1]!.id, 0.5, { kind: "dip-white" });
    let out = sequenceToFcpXml(s);
    let doc = new DOMParser().parseFromString(out.xml, "text/xml");
    const fx = doc.querySelector("video transitionitem effect")!;
    expect(fx.querySelector("effectid")!.textContent).toBe("Dip to Color Dissolve");
    expect(fx.querySelector("parameter value red")!.textContent).toBe("255");
    expect(doc.querySelector("audio transitionitem effectid")!.textContent).toBe(
      "KGAudioTransCrossFade3dB",
    );
    expect(out.notes.join(" ")).not.toMatch(/exported as cross dissolves/);
    s = addTransition(s, s.items[1]!.id, 0.5, { kind: "wipe", edge: "right" });
    out = sequenceToFcpXml(s);
    doc = new DOMParser().parseFromString(out.xml, "text/xml");
    expect(doc.querySelector("video transitionitem effectid")!.textContent).toBe("Cross Dissolve");
    expect(out.notes.join(" ")).toMatch(
      /1 wipe, push, slide, iris or zoom transition exported as cross dissolves/,
    );
    expect(out.notes.join(" ")).not.toMatch(/blend modes/);
    s = patchItem(s, s.items[0]!.id, { blend: "screen" });
    expect(sequenceToFcpXml(s).notes.join(" ")).toMatch(
      /1 clip with blend modes or green\/blue screen keys/,
    );
    s = patchItem(s, s.items[0]!.id, { vignette: 0.5 });
    expect(sequenceToFcpXml(s).notes.join(" ")).toMatch(/1 clip with blur, sharpen or vignette/);
  });

  it("puts overlapping clips on extra tracks and carries opacity, volume and mutes", () => {
    const doc = parse(sequenceToFcpXml(project()).xml);
    const video = doc.querySelectorAll("media > video > track");
    expect(video).toHaveLength(3); // V1, V2, V2 (overlap lane)
    const overlap = video[2]!.querySelector("clipitem")!;
    expect(overlap.querySelector("effectid")!.textContent).toBe("opacity");
    expect(overlap.querySelector("parameter > value")!.textContent).toBe("40");
    const audio = doc.querySelectorAll("media > audio > track");
    expect(audio).toHaveLength(2); // V1's sound, A1
    const quiet = Array.from(audio[0]!.querySelectorAll("clipitem")).at(-1)!;
    expect(quiet.querySelector("effectid")!.textContent).toBe("audiolevels");
    expect(quiet.querySelector("parameter > value")!.textContent).toBe("0.5");
    expect(text(audio[1]!, "enabled")).toBe("FALSE"); // A1 muted
    expect(audio[0]!.querySelector("transitionitem effectid")!.textContent).toBe(
      "KGAudioTransCrossFade3dB",
    );
  });
  it("links each video clip to its sound and defines every file once", () => {
    const doc = parse(sequenceToFcpXml(project()).xml);
    const first = doc.querySelector("media > video > track > clipitem")!;
    const linked = kids(first, "link").map((l) => [
      text(l, "mediatype"),
      text(l, "trackindex"),
      text(l, "clipindex"),
    ]);
    expect(linked).toEqual([
      ["video", "1", "1"],
      ["audio", "1", "1"],
    ]);
    const files = Array.from(doc.querySelectorAll("file"));
    const full = files.filter((f) => f.querySelector("pathurl"));
    expect(full.map((f) => f.querySelector("pathurl")!.textContent)).toEqual([
      "file://localhost/A%20roll%20%26%20co.mp4",
      "file://localhost/logo.png",
      "file://localhost/music.mp3",
    ]);
    expect(new Set(files.map((f) => f.id)).size).toBe(3);
    // A still image's clip runs from 0 in its "media".
    const logo = doc.querySelectorAll("media > video > track")[1]!.querySelector("clipitem")!;
    expect([text(logo, "in"), text(logo, "out")]).toEqual(["0", "150"]);
  });
  it("turns titles into markers and lists what didn't transfer", () => {
    const r = sequenceToFcpXml(project());
    const marker = parse(r.xml).querySelector("sequence > marker")!;
    expect([text(marker, "name"), text(marker, "in"), text(marker, "out")]).toEqual([
      "Hello <world>",
      "30",
      "180",
    ]);
    expect(text(marker, "comment")).toBe("Title (V3): Hello <world> / second line");
    expect(r.clips).toBe(6);
    expect(r.notes.join("\n")).toMatch(/1 clip with position, scale or rotation/);
    expect(r.notes.join("\n")).toMatch(/1 title exported as markers/);
  });
});

describe("lanes", () => {
  it("keeps crossfaded pairs together and spreads overlaps onto new lanes", () => {
    const s = project();
    expect(lanes(s, "V1", () => true).map((l) => l.length)).toEqual([3]);
    expect(lanes(s, "V2", () => true).map((l) => l.length)).toEqual([1, 1]);
  });
});
