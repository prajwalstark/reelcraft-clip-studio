import { describe, expect, it } from "vitest";
import pkg from "../../../package.json";
import { MAX_SAMPLES, MEDIAPIPE_VERSION, sampleTimes } from "./reframe-analyse";

describe("reframe analysis", () => {
  it("loads the detector runtime matching the installed package", () => {
    expect(pkg.dependencies["@mediapipe/tasks-vision"]).toBe(MEDIAPIPE_VERSION);
  });
  it("samples 5 times a second, fewer for long clips, inside the clip", () => {
    const short = sampleTimes(10, 12);
    expect(short).toHaveLength(11);
    expect(short[0]).toBe(10);
    expect(short.at(-1)).toBeLessThan(12);
    const long = sampleTimes(0, 3600);
    expect(long.length).toBeLessThanOrEqual(MAX_SAMPLES + 1);
    expect(long.at(-1)).toBeLessThan(3600);
    expect(sampleTimes(5, 5.1).length).toBeGreaterThanOrEqual(2);
  });
});
