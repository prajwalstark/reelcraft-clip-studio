// Subtitle files for Sequence Studio: export the timeline's captions (or every title) as SubRip
// (.srt) or WebVTT (.vtt), and bring an .srt / .vtt file in as caption titles.
import { parseTime, type Caption } from "@/lib/reelforge/core";
import { brandTitle, getKit } from "./brand";
import { type CaptionLook, captionsIn, captionsToTitles } from "./autocaptions";
import { type Sequence, type TrackId, MAX_SECONDS, end } from "./model";
import type { Title } from "./titles";

export interface Cue {
  /** Timeline frames, [start, end). */
  start: number;
  end: number;
  text: string;
  /** When each word after the first is spoken, in timeline seconds (word-by-word captions). */
  words?: number[] | undefined;
}

/**
 * The cues to export, in time order: caption titles (or every title) on video tracks that are
 * shown, with text. Text keeps its line breaks; blank lines are dropped, since a blank line ends
 * a cue in both formats.
 */
export function subtitleCues(s: Sequence, scope: "captions" | "titles" = "captions"): Cue[] {
  const hidden = new Set(s.tracks.filter((t) => t.hidden).map((t) => t.id));
  return s.items
    .filter((c) => c.title && (scope === "titles" || c.title.caption) && !hidden.has(c.track))
    .map((c) => {
      const text = c
        .title!.text.split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .join("\n");
      const times = c.title!.wordTimes;
      const words =
        times && times.length > 1 ? times.slice(1).map((t) => c.start / s.fps + t) : undefined;
      return { start: c.start, end: end(c), text, words, track: c.track };
    })
    .filter((c) => c.text && c.end > c.start)
    .sort((a, b) => a.start - b.start || a.end - b.end || a.track.localeCompare(b.track))
    .map(({ track: _track, ...cue }) => cue);
}

/** HH:MM:SS,mmm (SRT) or HH:MM:SS.mmm (VTT) for a time in milliseconds. */
export function subtitleTime(ms: number, sep: "," | ".") {
  const t = Math.max(0, Math.round(ms));
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(t / 3600000))}:${p(Math.floor(t / 60000) % 60)}:${p(Math.floor(t / 1000) % 60)}${sep}${p(t % 1000, 3)}`;
}
const ms = (frame: number, fps: number) => Math.round((frame * 1000) / fps);

/** "-->" in the text would read as a timing line. */
const safe = (text: string) => text.replace(/-->/g, "→");

/**
 * SubRip has no escapes, and players read anything like a tag as formatting and hide it, so
 * tag-like text ("<one>") gets single angle quotes ("‹one›"); other angle brackets ("<3") stay.
 */
const srtText = (text: string) => safe(text).replace(/<([^<>\n]*)>/g, "‹$1›");

/** SubRip: numbered cues, CRLF line ends (what most players and editors expect). */
export function toSrt(cues: readonly Cue[], fps: number) {
  return cues
    .map(
      (c, i) =>
        `${i + 1}\r\n${subtitleTime(ms(c.start, fps), ",")} --> ${subtitleTime(ms(c.end, fps), ",")}\r\n${srtText(c.text).replace(/\n/g, "\r\n")}\r\n`,
    )
    .join("\r\n");
}

const escapeVtt = (text: string) =>
  safe(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * WebVTT. With `words`, word-by-word captions carry a timestamp tag before each word after the
 * first (`<00:00:01.200>`), so players that support it reveal the words as they're spoken.
 */
export function toVtt(cues: readonly Cue[], fps: number, opts: { words?: boolean } = {}) {
  const body = cues.map((c) => {
    const startMs = ms(c.start, fps),
      endMs = ms(c.end, fps);
    let text = escapeVtt(c.text);
    if (opts.words && c.words?.length) {
      // Tokens alternate word / whitespace; tag each word after the first while the times stay
      // inside the cue and keep increasing.
      const parts = text.split(/(\s+)/);
      let word = -1,
        last = startMs;
      text = parts
        .map((part) => {
          if (!part || /^\s+$/.test(part)) return part;
          word++;
          const at = word > 0 ? Math.round((c.words![word - 1] ?? NaN) * 1000) : NaN;
          if (!(at > last && at < endMs)) return part;
          last = at;
          return `<${subtitleTime(at, ".")}>${part}`;
        })
        .join("");
    }
    return `${subtitleTime(startMs, ".")} --> ${subtitleTime(endMs, ".")}\n${text}\n`;
  });
  return `WEBVTT\n\n${body.join("\n")}`;
}

export interface ImportOptions {
  look: CaptionLook;
  track: TrackId;
  /** Remove existing captions on the track over the time the file covers. */
  replace: boolean;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  nbsp: "\u00a0",
  lrm: "\u200e",
  rlm: "\u200f",
  quot: '"',
  apos: "'",
};
/** Decode the character references WebVTT text uses (named, decimal and hex). */
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, ref: string) => {
    if (ref[0] === "#") {
      const n =
        ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[ref.toLowerCase()] ?? all;
  });

/**
 * Parse SubRip or WebVTT text into cues (seconds), in time order. WebVTT: tags (voices, styling,
 * word timestamps) are removed and character references decoded, and NOTE / STYLE / REGION
 * blocks skipped. SubRip: only its formatting tags (<i>, <b>, <u>, <font>) and {\an8}-style
 * position codes are removed, so other text in angle brackets is kept.
 */
export function parseSubtitleText(text: string): Caption[] {
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const vtt = /^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(clean);
  const out: Caption[] = [];
  for (const block of clean.split(/\n[ \t]*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    if (vtt && /^(NOTE|STYLE|REGION)\b/.test(lines[0] ?? "")) continue;
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const [a = "", rest = ""] = lines[at]!.split("-->");
    const start = parseTime(a);
    const finish = parseTime(rest.trim().split(/\s+/)[0] ?? "");
    let body = lines.slice(at + 1).join("\n");
    body = vtt
      ? decode(body.replace(/<[^>]*>/g, ""))
      : body.replace(/<\/?(?:i|b|u|font)(?:\s[^>]*)?>/gi, "").replace(/\{\\[^}]*\}/g, "");
    body = body
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .join("\n");
    if (!Number.isFinite(start) || !Number.isFinite(finish) || finish <= start || !body) continue;
    out.push({ id: `cue-${out.length + 1}`, start, end: finish, text: body });
  }
  return out.sort((x, y) => x.start - y.start);
}

/**
 * Read an .srt / .vtt file as caption cues in timeline seconds. Files timed from a 1-hour start
 * (broadcast timecode) are moved to the start of the sequence.
 */
export function readSubtitleFile(text: string) {
  const cues = parseSubtitleText(text);
  const hour = cues.length > 0 && cues.every((c) => c.start >= 3600) ? 3600 : 0;
  return {
    cues: hour ? cues.map((c) => ({ ...c, start: c.start - hour, end: c.end - hour })) : cues,
    shifted: hour > 0,
  };
}

/**
 * Add subtitle cues as caption titles (styled like auto-captions with the chosen look, and the
 * project's brand kit if it has one). Cues past the 3-minute limit are left out and counted.
 */
export function importSubtitles(s: Sequence, cues: readonly Caption[], opts: ImportOptions) {
  if (!cues.length) throw new Error("No subtitles found in that file.");
  const limit = MAX_SECONDS * s.fps;
  const inside = cues
    .filter((c) => Math.round(c.start * s.fps) < limit)
    .sort((a, b) => a.start - b.start);
  if (!inside.length)
    throw new Error(`Every subtitle starts after the ${MAX_SECONDS / 60}-minute sequence limit.`);
  const from = Math.max(0, Math.round(inside[0]!.start * s.fps));
  const to = Math.min(limit, Math.round(Math.max(...inside.map((c) => c.end)) * s.fps));
  const kit = getKit(s.brandKitId);
  const style = kit ? (t: Title) => brandTitle(t, kit) : undefined;
  const replaced = opts.replace ? captionsIn(s, opts.track, from, to).length : 0;
  const r = captionsToTitles(
    s,
    // The file's own word timings aren't kept; the whole caption fades in.
    inside.map(({ words: _words, ...c }) => c),
    {
      look: opts.look,
      reveal: "line",
      track: opts.track,
      start: from,
      end: to,
      replace: opts.replace,
    },
    style,
  );
  return { sequence: r.sequence, added: r.added, skipped: cues.length - inside.length, replaced };
}
