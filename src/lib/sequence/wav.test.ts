import { describe, expect, it } from "vitest";
import { decodeWav, encodeWav, seededRandom, validWavBits } from "./wav";
import { exportWav, RATE } from "./media";
import { addItem, fresh, patchItem, setTrackMix, type Sequence } from "./model";

const sine = (n: number, amp: number, hz = 997) =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE));
const tag = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

describe("encodeWav", () => {
  it("writes a standard PCM header", () => {
    const b = encodeWav([new Float32Array(10), new Float32Array(10)], RATE, 16);
    const v = view(b);
    expect(tag(b, 0)).toBe("RIFF");
    expect(v.getUint32(4, true)).toBe(b.length - 8);
    expect(tag(b, 8)).toBe("WAVE");
    expect(tag(b, 12)).toBe("fmt ");
    expect(v.getUint32(16, true)).toBe(16);
    expect(v.getUint16(20, true)).toBe(1); // PCM
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(RATE);
    expect(v.getUint32(28, true)).toBe(RATE * 4); // byte rate
    expect(v.getUint16(32, true)).toBe(4); // block align
    expect(v.getUint16(34, true)).toBe(16);
    expect(tag(b, b.length - 8 - 40)).toBe("data");
    expect(v.getUint32(b.length - 40 - 4, true)).toBe(40);
  });

  it("marks 32-bit as IEEE float with a fact chunk", () => {
    const b = encodeWav([new Float32Array(7), new Float32Array(7)], RATE, 32);
    const v = view(b);
    expect(v.getUint32(16, true)).toBe(18);
    expect(v.getUint16(20, true)).toBe(3);
    expect(v.getUint16(34, true)).toBe(32);
    expect(tag(b, 38)).toBe("fact");
    expect(v.getUint32(46, true)).toBe(7);
  });

  it("round-trips 24-bit and float exactly enough, with odd data padded", () => {
    const x = sine(4801, 0.5);
    const b24 = encodeWav([x], RATE, 24);
    expect(b24.length % 2).toBe(0); // 4801 × 3 bytes is odd: one pad byte
    const d24 = decodeWav(b24);
    expect(d24.bits).toBe(24);
    expect(d24.channels[0]!.length).toBe(4801);
    let worst = 0;
    for (let i = 0; i < x.length; i++)
      worst = Math.max(worst, Math.abs(d24.channels[0]![i]! - x[i]!));
    expect(worst).toBeLessThanOrEqual(0.5 / 8388607 + 1e-9);
    const d32 = decodeWav(encodeWav([x], RATE, 32));
    expect(d32.format).toBe(3);
    expect(Array.from(d32.channels[0]!)).toEqual(Array.from(x));
  });

  it("dithers 16-bit with TPDF noise, but keeps digital silence silent", () => {
    const x = sine(RATE, 0.25);
    x.fill(0, 0, 1000);
    const out = decodeWav(encodeWav([x, x], RATE, 16)).channels;
    let sum = 0,
      sq = 0,
      worst = 0;
    for (let i = 1000; i < x.length; i++) {
      const e = (out[0]![i]! - x[i]!) * 32767;
      sum += e;
      sq += e * e;
      worst = Math.max(worst, Math.abs(e));
    }
    const n = x.length - 1000;
    expect(Math.abs(sum / n)).toBeLessThan(0.02); // no DC
    // Rounding (1/12) plus triangular dither (1/6) gives an error power of ¼ LSB².
    expect(sq / n).toBeGreaterThan(0.22);
    expect(sq / n).toBeLessThan(0.28);
    expect(worst).toBeLessThanOrEqual(1.5 + 1e-6);
    expect(out[0]!.subarray(0, 1000).every((v) => v === 0)).toBe(true);
    // Channels get independent dither.
    expect(out[0]!.subarray(1000).some((v, i) => v !== out[1]![i + 1000])).toBe(true);
  });

  it("is deterministic for the same mix", () => {
    const x = sine(2000, 0.3);
    expect(encodeWav([x], RATE, 16)).toEqual(encodeWav([x], RATE, 16));
    expect(encodeWav([x], RATE, 16, { random: seededRandom(1) })).not.toEqual(
      encodeWav([x], RATE, 16, { random: seededRandom(2) }),
    );
  });

  it("clips PCM at full scale but keeps float overs", () => {
    const x = new Float32Array([1.5, -1.5, 1, -1]);
    const d16 = decodeWav(encodeWav([x], RATE, 16, { random: () => 0.5 })).channels[0]!;
    expect(Array.from(d16, (v) => Math.round(v * 32767))).toEqual([32767, -32768, 32767, -32767]);
    const d24 = decodeWav(encodeWav([x], RATE, 24)).channels[0]!;
    expect(Array.from(d24, (v) => Math.round(v * 8388607))).toEqual([
      8388607, -8388608, 8388607, -8388607,
    ]);
    expect(Array.from(decodeWav(encodeWav([x], RATE, 32)).channels[0]!)).toEqual([
      1.5, -1.5, 1, -1,
    ]);
  });

  it("names the file in an INFO chunk, in plain ASCII", () => {
    const d = decodeWav(encodeWav([new Float32Array(3)], RATE, 24, { title: "Café — take 2 🎬" }));
    expect(d.info).toEqual({ INAM: "Cafe  take 2", ISFT: "ReelCraft Sequence Studio" });
  });

  it("only accepts the three bit depths", () => {
    expect([16, 24, 32, 8, "24", null].map(validWavBits)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe("exportWav", () => {
  function project(): Sequence {
    let s = fresh();
    s.assets = [
      {
        id: "a",
        name: "a.wav",
        kind: "audio",
        size: 1,
        lastModified: 0,
        duration: 10,
        origin: 0,
        width: 0,
        height: 0,
        hasAudio: true,
        peaks: [],
      },
      {
        id: "p",
        name: "still.png",
        kind: "image",
        size: 1,
        lastModified: 0,
        duration: 5,
        origin: 0,
        width: 100,
        height: 100,
        hasAudio: false,
        peaks: [],
      },
    ];
    s = addItem(s, "p", "V1", 0);
    s = addItem(s, "a", "A1", 0);
    return s;
  }
  const signal = new AbortController().signal,
    quiet = () => {};

  it("refuses an empty sequence or a mix nobody hears", async () => {
    await expect(exportWav(fresh(), new Map(), 24, signal, quiet)).rejects.toThrow(/Add clips/);
    const s = project();
    await expect(
      exportWav(setTrackMix(s, "A1", { gain: -60 }), new Map(), 24, signal, quiet),
    ).rejects.toThrow(/Nothing to export/);
    await expect(
      exportWav(setTrackMix(s, "V1", { solo: true }), new Map(), 24, signal, quiet),
    ).rejects.toThrow(/Nothing to export/);
    const a1 = s.items.find((c) => c.track === "A1")!;
    await expect(
      exportWav(patchItem(s, a1.id, { volume: 0 }), new Map(), 24, signal, quiet),
    ).rejects.toThrow(/Nothing to export/);
  });

  it("needs only the files of clips that are heard", async () => {
    await expect(exportWav(project(), new Map(), 24, signal, quiet)).rejects.toThrow(
      /Relink a\.wav/,
    );
  });
});
