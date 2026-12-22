import { describe, expect, it } from "vitest";
import type { Caption } from "@/lib/reelforge/core";
import { captionsToTitles } from "./autocaptions";
import { addItem, addTitle, fresh, type Sequence } from "./model";
import {
  importSubtitles,
  parseSubtitleText,
  readSubtitleFile,
  subtitleCues,
  subtitleTime,
  toSrt,
  toVtt,
} from "./subtitles";

function seq(): Sequence {
  const s = fresh();
  s.assets = [
    {
      id: "talk",
      name: "talk.mp4",
      kind: "video",
      size: 1,
      lastModified: 1,
      duration: 60,
      origin: 0,
      width: 1920,
      height: 1080,
      hasAudio: true,
      peaks: [],
    },
  ];
  return addItem(s, "talk", "V1", 0);
}
const cue = (start: number, end: number, text: string, timed = false): Caption => {
  const words = text.split(" ");
  const step = (end - start) / words.length;
  return {
    id: text,
    start,
    end,
    text,
    ...(timed
      ? {
          words: words.map((w, i) => ({
            text: w,
            start: start + i * step,
            end: start + (i + 1) * step,
          })),
        }
      : {}),
  };
};
/** Two word-by-word captions on V3 and a plain title on V2. */
function captioned(): Sequence {
  let s = captionsToTitles(
    seq(),
    [cue(1, 2.5, "Hello there world", true), cue(3, 4, "Second <one> & more", true)],
    { look: "subtitle", reveal: "words", track: "V3", start: 0, end: 1800, replace: false },
  ).sequence;
  s = addTitle(s, 0, { track: "V2", title: { text: "Opening\n\nTitle" } });
  return s;
}

describe("subtitle export", () => {
  it("collects captions (or every title) in time order, from shown tracks", () => {
    const s = captioned();
    const caps = subtitleCues(s);
    expect(caps.map((c) => [c.start, c.end, c.text.replace(/\n/g, " ")])).toEqual([
      [30, 75, "Hello there world"],
      [90, 120, "Second <one> & more"],
    ]);
    // Word times after the first word, in timeline seconds.
    expect(caps[0]!.words!.map((w) => +w.toFixed(3))).toEqual([1.5, 2]);
    const all = subtitleCues(s, "titles");
    expect(all.map((c) => c.text)).toEqual(["Opening\nTitle", caps[0]!.text, caps[1]!.text]);
    // A hidden track's titles aren't in the picture, so they're left out.
    const hidden = {
      ...s,
      tracks: s.tracks.map((t) => (t.id === "V3" ? { ...t, hidden: true } : t)),
    };
    expect(subtitleCues(hidden)).toEqual([]);
    expect(subtitleCues(hidden, "titles").map((c) => c.text)).toEqual(["Opening\nTitle"]);
  });

  it("writes SubRip with numbered cues, millisecond times and CRLF", () => {
    expect(subtitleTime(3723004.4, ",")).toBe("01:02:03,004");
    expect(subtitleTime(-5, ".")).toBe("00:00:00.000");
    const srt = toSrt(
      [
        { start: 30, end: 75, text: "Hello\nthere" },
        { start: 90, end: 120, text: "A --> B" },
      ],
      30,
    );
    expect(srt).toBe(
      "1\r\n00:00:01,000 --> 00:00:02,500\r\nHello\r\nthere\r\n\r\n" +
        "2\r\n00:00:03,000 --> 00:00:04,000\r\nA → B\r\n",
    );
    // Tag-like text would be hidden by players as formatting: it gets angle quotes.
    expect(toSrt([{ start: 0, end: 30, text: "Say <one> but <3" }], 30)).toContain(
      "Say ‹one› but <3",
    );
    // At 24 fps one frame is 41.667 ms.
    expect(toSrt([{ start: 1, end: 25, text: "x" }], 24)).toContain(
      "00:00:00,042 --> 00:00:01,042",
    );
  });

  it("writes WebVTT, escaping markup and optionally tagging spoken words", () => {
    const s = captioned();
    const caps = subtitleCues(s);
    const plain = toVtt(caps, 30);
    expect(plain.startsWith("WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n")).toBe(true);
    expect(plain).toContain("Second &lt;one&gt; &amp; more");
    expect(plain).not.toContain("<00:");
    const timed = toVtt(caps, 30, { words: true });
    expect(timed).toContain("Hello <00:00:01.500>there <00:00:02.000>world");
    // Times outside the cue, or going backward, are left untagged.
    const odd = toVtt([{ start: 0, end: 30, text: "a b c", words: [0.5, 0.2] }], 30, {
      words: true,
    });
    expect(odd).toContain("a <00:00:00.500>b c");
  });
});

describe("subtitle import", () => {
  it("parses SRT formatting tags but keeps other angle-bracket text, and decodes VTT", () => {
    const srt = parseSubtitleText(
      '1\n00:00:01,000 --> 00:00:02,000\n{\\an8}<i>Hello</i> <one>\n<font color="red">there</font>\n',
    );
    expect(srt.map((c) => c.text)).toEqual(["Hello <one>\nthere"]);
    const vtt = parseSubtitleText(
      "WEBVTT - film\n\nNOTE a comment --> not a cue\n\nSTYLE\n::cue { color: red }\n\n" +
        "intro\n00:01.500 --> 00:02.000 line:0\n<c.loud>Fish &amp; chips &lt;3 &#x2014; <00:01.800>ok</c>\n",
    );
    expect(vtt.map((c) => [c.start, c.end, c.text])).toEqual([
      [1.5, 2, "Fish & chips <3 \u2014 ok"],
    ]);
  });

  it("round-trips WebVTT: escaped text and word timings come back as the same text", () => {
    const s = captioned();
    const vtt = toVtt(subtitleCues(s), s.fps, { words: true });
    expect(parseSubtitleText(vtt).map((c) => c.text.replace(/\n/g, " "))).toEqual([
      "Hello there world",
      "Second <one> & more",
    ]);
  });

  it("reads SRT and VTT (tags removed) and moves files timed from 1 hour to the start", () => {
    const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000 align:start\n<v Sam>Hi <b>there</b>\n";
    expect(readSubtitleFile(vtt).cues.map((c) => [c.start, c.end, c.text])).toEqual([
      [1, 2, "Hi there"],
    ]);
    const hour = readSubtitleFile(
      "1\r\n01:00:02,000 --> 01:00:03,500\r\nLate\r\n\r\n2\r\n01:00:05,000 --> 01:00:06,000\r\nLater\r\n",
    );
    expect(hour.shifted).toBe(true);
    expect(hour.cues.map((c) => [c.start, c.end])).toEqual([
      [2, 3.5],
      [5, 6],
    ]);
    expect(readSubtitleFile("not subtitles").cues).toEqual([]);
  });

  it("adds cues as caption titles with the chosen look, replacing captions only where the file has subtitles", () => {
    let s = captionsToTitles(seq(), [cue(1, 2, "keep me"), cue(20, 21, "replace me")], {
      look: "boxed",
      reveal: "line",
      track: "V3",
      start: 0,
      end: 1800,
      replace: false,
    }).sequence;
    const read = [cue(19, 20.5, "New one"), cue(22, 23, "New two"), cue(400, 401, "Too late")];
    const r = importSubtitles(s, read, { look: "bold", track: "V3", replace: true });
    expect([r.added, r.skipped, r.replaced]).toEqual([2, 1, 1]);
    s = r.sequence;
    const caps = s.items.filter((c) => c.title?.caption).sort((a, b) => a.start - b.start);
    expect(caps.map((c) => [c.start, c.frames, c.title!.text])).toEqual([
      [30, 30, "keep me"],
      [570, 45, "New one"],
      [660, 30, "New two"],
    ]);
    // The chosen look (Bold centre), revealed as whole captions.
    expect(caps[1]!.title!.color).toBe("#ffe14d");
    expect(caps[1]!.title!.animIn?.type).toBe("fade");
    expect(caps[1]!.y).toBe(0.7);
  });

  it("refuses empty files, files entirely past the limit and locked tracks", () => {
    const opts = { look: "subtitle" as const, track: "V3" as const, replace: false };
    expect(() => importSubtitles(seq(), [], opts)).toThrow(/No subtitles/);
    expect(() => importSubtitles(seq(), [cue(200, 201, "x")], opts)).toThrow(/after the 3-minute/);
    const locked = {
      ...seq(),
      tracks: seq().tracks.map((t) => (t.id === "V3" ? { ...t, locked: true } : t)),
    };
    expect(() => importSubtitles(locked, [cue(1, 2, "x")], opts)).toThrow(/locked/);
  });

  it("round-trips: an exported SRT imports back to the same frames and text (tags quoted)", () => {
    const s = captioned();
    const srt = toSrt(subtitleCues(s), s.fps);
    const back = importSubtitles(seq(), readSubtitleFile(srt).cues, {
      look: "subtitle",
      track: "V2",
      replace: false,
    }).sequence;
    expect(subtitleCues(back).map((c) => [c.start, c.end, c.text.replace(/\n/g, " ")])).toEqual(
      subtitleCues(s).map((c) => [
        c.start,
        c.end,
        c.text.replace(/\n/g, " ").replace("<one>", "‹one›"),
      ]),
    );
  });
});
