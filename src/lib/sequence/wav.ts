/** WAV (RIFF WAVE) files of the sequence's mix: 16- or 24-bit PCM, or 32-bit float. */

export type WavBits = 16 | 24 | 32;
export const WAV_FORMATS: { bits: WavBits; label: string; hint: string }[] = [
  { bits: 16, label: "WAV 16-bit", hint: "CD quality, plays everywhere (dithered)" },
  { bits: 24, label: "WAV 24-bit", hint: "Studio masters and editing" },
  { bits: 32, label: "WAV 32-bit float", hint: "Keeps peaks above full scale" },
];
export const validWavBits = (v: unknown): v is WavBits => v === 16 || v === 24 || v === 32;

/** Largest file a RIFF size field can describe. */
const RIFF_MAX = 0xffffffff;

/** A tiny deterministic PRNG (mulberry32), so a mix always writes the same file. */
export function seededRandom(seed = 0x5eed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** INFO text: printable ASCII only, so every reader shows it the same way. */
const ascii = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, 255);

function infoChunk(tags: [string, string][]) {
  const items = tags
    .map(([id, text]) => [id, ascii(text)] as const)
    .filter(([, text]) => text.length);
  if (!items.length) return null;
  // Each sub-chunk: id, size, NUL-terminated text, padded to an even length.
  const size = 4 + items.reduce((n, [, t]) => n + 8 + ((t.length + 2) & ~1), 0);
  const bytes = new Uint8Array(8 + size),
    view = new DataView(bytes.buffer);
  const put = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i);
  };
  put(0, "LIST");
  view.setUint32(4, size, true);
  put(8, "INFO");
  let at = 12;
  for (const [id, text] of items) {
    put(at, id);
    view.setUint32(at + 4, text.length + 1, true);
    put(at + 8, text);
    at += 8 + ((text.length + 2) & ~1);
  }
  return bytes;
}

/**
 * Interleaves `channels` into a WAV file.
 * - 16-bit gets TPDF dither (±1 LSB), except on exact digital silence, which stays silent.
 * - 16- and 24-bit clip at full scale; 32-bit float keeps samples above it.
 */
export function encodeWav(
  channels: Float32Array[],
  rate: number,
  bits: WavBits,
  options: { title?: string; software?: string; random?: () => number } = {},
): Uint8Array<ArrayBuffer> {
  if (!channels.length) throw new Error("No audio to write.");
  const frames = channels[0]!.length,
    count = channels.length,
    bytesPer = bits / 8,
    block = bytesPer * count,
    dataSize = frames * block;
  const float = bits === 32;
  const info = infoChunk([
    ["INAM", options.title ?? ""],
    ["ISFT", options.software ?? "ReelCraft Sequence Studio"],
  ]);
  const fmtSize = float ? 18 : 16,
    factSize = float ? 12 : 0;
  const total = 12 + 8 + fmtSize + factSize + (info?.length ?? 0) + 8 + dataSize + (dataSize & 1);
  if (total - 8 > RIFF_MAX) throw new Error("The mix is too long for a WAV file (4 GB limit).");
  const bytes = new Uint8Array(total),
    view = new DataView(bytes.buffer);
  const put = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i);
  };
  put(0, "RIFF");
  view.setUint32(4, total - 8, true);
  put(8, "WAVE");
  let at = 12;
  put(at, "fmt ");
  view.setUint32(at + 4, fmtSize, true);
  view.setUint16(at + 8, float ? 3 : 1, true); // WAVE_FORMAT_IEEE_FLOAT : WAVE_FORMAT_PCM
  view.setUint16(at + 10, count, true);
  view.setUint32(at + 12, rate, true);
  view.setUint32(at + 16, rate * block, true);
  view.setUint16(at + 20, block, true);
  view.setUint16(at + 22, bits, true);
  if (float) view.setUint16(at + 24, 0, true); // cbSize
  at += 8 + fmtSize;
  if (float) {
    put(at, "fact");
    view.setUint32(at + 4, 4, true);
    view.setUint32(at + 8, frames, true);
    at += factSize;
  }
  if (info) {
    bytes.set(info, at);
    at += info.length;
  }
  put(at, "data");
  view.setUint32(at + 4, dataSize, true);
  at += 8;

  const random = options.random ?? seededRandom();
  if (float) {
    for (let i = 0; i < frames; i++)
      for (let ch = 0; ch < count; ch++, at += 4) view.setFloat32(at, channels[ch]![i]!, true);
  } else if (bits === 16) {
    for (let i = 0; i < frames; i++)
      for (let ch = 0; ch < count; ch++, at += 2) {
        const x = channels[ch]![i]!;
        const v = x === 0 ? 0 : Math.round(x * 32767 + random() - random());
        view.setInt16(at, Math.max(-32768, Math.min(32767, v)), true);
      }
  } else {
    for (let i = 0; i < frames; i++)
      for (let ch = 0; ch < count; ch++, at += 3) {
        const v = Math.max(-8388608, Math.min(8388607, Math.round(channels[ch]![i]! * 8388607)));
        bytes[at] = v & 0xff;
        bytes[at + 1] = (v >> 8) & 0xff;
        bytes[at + 2] = (v >> 16) & 0xff;
      }
  }
  return bytes;
}

/** Reads a WAV written by `encodeWav` (or any plain PCM/float WAV) back to channels in −1…1. */
export function decodeWav(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file.");
  let at = 12,
    format = 0,
    count = 0,
    rate = 0,
    bits = 0;
  const info: Record<string, string> = {};
  while (at + 8 <= bytes.length) {
    const id = tag(at),
      size = view.getUint32(at + 4, true),
      body = at + 8;
    if (id === "fmt ") {
      format = view.getUint16(body, true);
      count = view.getUint16(body + 2, true);
      rate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === "LIST" && tag(body) === "INFO") {
      for (let p = body + 4; p + 8 <= body + size;) {
        const len = view.getUint32(p + 4, true);
        info[tag(p)] = String.fromCharCode(...bytes.subarray(p + 8, p + 8 + len)).replace(
          /\0+$/,
          "",
        );
        p += 8 + len + (len & 1);
      }
    } else if (id === "data") {
      const bytesPer = bits / 8,
        frames = Math.floor(size / (bytesPer * count));
      const channels = Array.from({ length: count }, () => new Float32Array(frames));
      let p = body;
      for (let i = 0; i < frames; i++)
        for (let ch = 0; ch < count; ch++, p += bytesPer) {
          channels[ch]![i] =
            format === 3
              ? view.getFloat32(p, true)
              : bits === 16
                ? view.getInt16(p, true) / 32767
                : (view.getUint8(p) | (view.getUint8(p + 1) << 8) | (view.getInt8(p + 2) << 16)) /
                  8388607;
        }
      return { format, rate, bits, channels, info };
    }
    at = body + size + (size & 1);
  }
  throw new Error("WAV file has no audio data.");
}
