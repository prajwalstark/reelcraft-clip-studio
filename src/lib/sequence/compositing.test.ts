import { describe, expect, it } from "vitest";
import {
  BLENDS,
  BLUE_SCREEN,
  DEFAULT_KEY,
  blendLabel,
  compositeOp,
  keyPixels,
  readBlend,
  readKey,
} from "./compositing";

const px = (...rgb: [number, number, number][]) =>
  new Uint8ClampedArray(rgb.flatMap(([r, g, b]) => [r, g, b, 255]));
const alpha = (d: Uint8ClampedArray, i: number) => d[i * 4 + 3]!;
const rgb = (d: Uint8ClampedArray, i: number) => [d[i * 4]!, d[i * 4 + 1]!, d[i * 4 + 2]!];

describe("blend modes", () => {
  it("maps every mode to a canvas operation", () => {
    expect(compositeOp(undefined)).toBe("source-over");
    expect(compositeOp("normal")).toBe("source-over");
    expect(compositeOp("add")).toBe("lighter");
    expect(compositeOp("multiply")).toBe("multiply");
    expect(new Set(BLENDS.map((b) => compositeOp(b.id))).size).toBe(BLENDS.length);
    expect(blendLabel("color-dodge")).toBe("Colour dodge");
  });
  it("reads only known modes, and Normal as absent", () => {
    expect(readBlend("screen")).toBe("screen");
    expect(readBlend("normal")).toBeUndefined();
    expect(readBlend("source-over")).toBeUndefined();
    expect(readBlend(3)).toBeUndefined();
  });
});

describe("chroma key", () => {
  it("removes the screen, keeps greys and other colours, with a soft edge between", () => {
    const d = px(
      [0, 177, 64], // the screen
      [20, 160, 70], // a slightly different, shadowed green
      [0, 0, 0],
      [255, 255, 255],
      [128, 128, 128],
      [220, 40, 40], // red
      [230, 180, 150], // skin
      [64, 152, 96], // half way: screen mixed with grey
    );
    keyPixels(d, { ...DEFAULT_KEY, spill: 0 });
    expect(alpha(d, 0)).toBe(0);
    expect(alpha(d, 1)).toBe(0);
    for (const i of [2, 3, 4, 5, 6]) expect(alpha(d, i)).toBe(255);
    expect(alpha(d, 7)).toBeGreaterThan(0);
    expect(alpha(d, 7)).toBeLessThan(255);
    // Kept pixels are unchanged without spill suppression.
    expect(rgb(d, 6)).toEqual([230, 180, 150]);
  });
  it("similarity widens what's removed", () => {
    const a = px([90, 160, 90]),
      b = px([90, 160, 90]);
    keyPixels(a, { ...DEFAULT_KEY, similarity: 0.2, smoothness: 0.05 });
    keyPixels(b, { ...DEFAULT_KEY, similarity: 0.8, smoothness: 0.05 });
    expect(alpha(a, 0)).toBe(255);
    expect(alpha(b, 0)).toBe(0);
  });
  it("takes the screen's tint off what's kept, keeping brightness", () => {
    const d = px([150, 200, 150]);
    keyPixels(d, { ...DEFAULT_KEY, similarity: 0.1, smoothness: 0.05, spill: 1 });
    const [r, g, b] = rgb(d, 0);
    expect(alpha(d, 0)).toBe(255);
    expect(g! - r!).toBeLessThan(15); // was 50 greener than red
    const y = 0.299 * r! + 0.587 * g! + 0.114 * b!;
    expect(Math.abs(y - (0.299 * 150 + 0.587 * 200 + 0.114 * 150))).toBeLessThan(2);
    // Greys have no tint to take out.
    const grey = px([128, 128, 128]);
    keyPixels(grey, { ...DEFAULT_KEY, spill: 1 });
    expect(rgb(grey, 0)).toEqual([128, 128, 128]);
  });
  it("keys blue screens and keeps existing transparency", () => {
    const d = new Uint8ClampedArray([0, 71, 187, 255, 240, 200, 40, 100, 0, 0, 0, 0]);
    keyPixels(d, { ...DEFAULT_KEY, color: BLUE_SCREEN });
    expect(alpha(d, 0)).toBe(0);
    expect(alpha(d, 1)).toBe(100);
    expect(alpha(d, 2)).toBe(0);
  });
  it("validates stored keys", () => {
    expect(readKey({ ...DEFAULT_KEY, color: "#00FF00", spill: 3 })).toEqual({
      ...DEFAULT_KEY,
      color: "#00ff00",
      spill: 1,
    });
    expect(readKey({ ...DEFAULT_KEY, color: "green" })).toBeUndefined();
    expect(readKey({ color: "#00ff00" })).toBeUndefined();
    expect(readKey(null)).toBeUndefined();
  });
});
