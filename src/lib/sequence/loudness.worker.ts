/// <reference lib="webworker" />
// Measures loudness off the main thread (true peak on a loud 3-minute mix takes seconds).
import { type Loudness, measureLoudness } from "./loudness";

export type LoudnessIn = { channels: Float32Array[]; rate: number; peak: boolean };
export type LoudnessOut = { ok: true; result: Loudness } | { ok: false; message: string };

self.onmessage = (e: MessageEvent<LoudnessIn>) => {
  const post = (m: LoudnessOut, transfer: Transferable[] = []) =>
    (self as unknown as Worker).postMessage(m, transfer);
  try {
    const { channels, rate, peak } = e.data;
    const result = measureLoudness(channels, rate, { peak });
    post({ ok: true, result }, [result.momentary.buffer, result.shortTerm.buffer]);
  } catch (err) {
    post({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
};
