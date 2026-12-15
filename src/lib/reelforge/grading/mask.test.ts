import { describe, expect, it } from "vitest";
import {
  blend,
  DEFAULT_MASK,
  dragMask,
  fromPicture,
  maskWeight,
  readMask,
  toMask,
  toPicture,
  type GradeMask,
  type PictureFrame,
} from "./mask";
import { NEUTRAL_GRADE, gradeActive, gradeKept, readColorGrade } from "./primaries";
import { gradeJobFor } from "./job";

const hard: GradeMask = { ...DEFAULT_MASK, x: 0.5, y: 0.5, w: 0.5, h: 0.5, feather: 0 };

describe("grading masks", () => {
  it("weights an ellipse: full inside, none outside, round in pixels whatever the aspect", () => {
    expect(maskWeight(hard, 0.5, 0.5, 16 / 9)).toBe(1);
    expect(maskWeight(hard, 0.74, 0.5, 16 / 9)).toBe(1);
    expect(maskWeight(hard, 0.76, 0.5, 16 / 9)).toBe(0);
    expect(maskWeight(hard, 0.5, 0.26, 16 / 9)).toBe(1);
    expect(maskWeight(hard, 0.5, 0.24, 16 / 9)).toBe(0);
    // The corner of the bounding box is outside an ellipse but inside a rectangle.
    expect(maskWeight(hard, 0.72, 0.72, 1)).toBe(0);
    expect(maskWeight({ ...hard, shape: "rect" }, 0.72, 0.72, 1)).toBe(1);
    expect(maskWeight({ ...hard, invert: true }, 0.5, 0.5, 1)).toBe(0);
    expect(maskWeight({ ...hard, invert: true }, 0.05, 0.05, 1)).toBe(1);
  });

  it("feathers smoothly across the edge, symmetric about it", () => {
    const m = { ...hard, feather: 0.4 };
    const at = (u: number) => maskWeight(m, u, 0.5, 1);
    expect(at(0.5)).toBe(1); // well inside: d = 0 < 0.6
    expect(at(0.75)).toBeCloseTo(0.5, 5); // on the edge
    expect(at(0.85)).toBe(0); // d = 1.4
    let last = 1;
    for (let u = 0.5; u <= 0.9; u += 0.01) {
      expect(at(u)).toBeLessThanOrEqual(last + 1e-9);
      last = at(u);
    }
    expect(at(0.7) + at(0.8)).toBeCloseTo(1, 5);
  });

  it("rotates clockwise in picture pixels", () => {
    const tall = { ...hard, w: 0.1, h: 0.8, shape: "rect" as const };
    expect(maskWeight(tall, 0.5, 0.85, 1)).toBe(1);
    expect(maskWeight(tall, 0.85, 0.5, 1)).toBe(0);
    const turned = { ...tall, rotation: 90 };
    expect(maskWeight(turned, 0.5, 0.85, 1)).toBe(0);
    expect(maskWeight(turned, 0.85, 0.5, 1)).toBe(1);
    // 45° clockwise: the top end leans right (screen y grows downward).
    const lean = { ...tall, rotation: 45 };
    expect(maskWeight(lean, 0.7, 0.3, 1)).toBe(1);
    expect(maskWeight(lean, 0.3, 0.3, 1)).toBe(0);
  });

  it("blends ungraded and graded colour by the weight", () => {
    expect(blend([0, 0.5, 1], [1, 0.5, 0], 0.25)).toEqual([0.25, 0.5, 0.75]);
  });

  it("validates project data and keeps a mask even before any grade is set", () => {
    expect(readMask({ shape: "star" })).toBeNull();
    expect(readMask({ shape: "rect", x: 9, w: -1, feather: "x", invert: 1 })).toEqual({
      ...DEFAULT_MASK,
      shape: "rect",
      x: 1.5,
      w: 0.02,
      invert: false,
    });
    const g = { ...NEUTRAL_GRADE, mask: hard };
    expect(gradeActive(g)).toBe(false);
    expect(gradeKept(g)).toBe(true);
    expect(readColorGrade(JSON.parse(JSON.stringify(g)))).toEqual(g);
    // A mask alone renders nothing; with a grade, the GPU job carries it.
    expect(gradeJobFor({ colorGrade: g })).toBeNull();
    const job = gradeJobFor({ colorGrade: { ...g, saturation: 0 } });
    expect(job?.mask).toEqual(hard);
  });

  it("maps monitor points to the picture and the mask, through the clip's rotation", () => {
    const f: PictureFrame = { cx: 500, cy: 300, w: 400, h: 200, rad: Math.PI / 2 };
    const p = fromPicture(f, { x: 0.75, y: 0.25 });
    const back = toPicture(f, p);
    expect(back.x).toBeCloseTo(0.75, 9);
    expect(back.y).toBeCloseTo(0.25, 9);
    // Rotated 90° clockwise, the picture's right edge points down the monitor.
    const right = fromPicture(f, { x: 1, y: 0.5 });
    expect(right.x).toBeCloseTo(500, 6);
    expect(right.y).toBeCloseTo(500, 6);
    const m = { ...hard, rotation: 90 };
    const local = toMask(m, f, fromPicture(f, { x: 0.5, y: 0.75 }));
    expect(local.x).toBeCloseTo(50, 6); // a quarter of the 200-unit height, along the mask's x
    expect(local.y).toBeCloseTo(0, 6);
  });

  it("drags: moves relative to the grab point, resizes about the centre, rotates with snapping", () => {
    const f: PictureFrame = { cx: 960, cy: 540, w: 1920, h: 1080, rad: 0 };
    const start = { mask: hard, at: { x: 1000, y: 500 } };
    const moved = dragMask("move", start, f, { x: 1192, y: 608 });
    expect(moved.x).toBeCloseTo(0.6, 9);
    expect(moved.y).toBeCloseTo(0.6, 9);
    expect(dragMask("right", start, f, { x: 960 + 480, y: 540 }).w).toBeCloseTo(0.5, 9);
    expect(dragMask("left", start, f, { x: 960 - 192, y: 900 }).w).toBeCloseTo(0.2, 9);
    expect(dragMask("top", start, f, { x: 0, y: 540 - 270 }).h).toBeCloseTo(0.5, 9);
    expect(dragMask("rotate", start, f, { x: 1060, y: 440 }).rotation).toBeCloseTo(45, 6);
    expect(dragMask("rotate", start, f, { x: 1060, y: 430 }, true).rotation).toBe(45);
    expect(dragMask("rotate", start, f, { x: 860, y: 540 }).rotation).toBe(-90);
    // Kept in range.
    expect(dragMask("move", start, f, { x: 99999, y: 0 }).x).toBe(1.5);
    expect(dragMask("right", start, f, { x: 960, y: 540 }).w).toBe(0.02);
  });
});
