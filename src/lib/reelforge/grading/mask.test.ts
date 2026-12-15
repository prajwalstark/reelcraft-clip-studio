import { describe, expect, it } from "vitest";
import {
  adjacentMaskKey,
  blend,
  clearMaskAnimation,
  DEFAULT_MASK,
  editMaskAt,
  maskAt,
  withMaskEase,
  withMaskKey,
  withoutMaskKey,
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

describe("animated masks", () => {
  const base: GradeMask = { ...DEFAULT_MASK, feather: 0.2 };
  // Keyed at 10 s and 12 s of the source: the subject moves right and grows.
  const animated = withMaskKey(withMaskKey(base, 10, { x: 0.3, w: 0.2 }), 12, {
    x: 0.7,
    w: 0.4,
    rotation: 90,
  });

  it("interpolates between keys and holds outside them", () => {
    expect(animated.keys).toHaveLength(2);
    const mid = maskAt(animated, 11);
    expect(mid.x).toBeCloseTo(0.5, 9);
    expect(mid.w).toBeCloseTo(0.3, 9);
    expect(mid.rotation).toBeCloseTo(45, 9);
    expect(mid.feather).toBeCloseTo(0.2, 9);
    expect(maskAt(animated, 11).keys).toBeUndefined();
    expect(maskAt(animated, 5).x).toBe(0.3);
    expect(maskAt(animated, 99).x).toBe(0.7);
    expect(maskAt(animated, null).x).toBe(0.3); // no clock: the first key
    expect(maskAt(base, 11)).toEqual(base); // a still mask ignores time
    // The second key started from the first key's geometry, plus its own changes.
    expect(animated.keys![1]).toMatchObject({ t: 12, y: base.y, h: base.h, feather: 0.2 });
  });

  it("auto-keys edits at the playhead, and leaves a still mask still", () => {
    const moved = editMaskAt(animated, 11, { ...maskAt(animated, 11), y: 0.8, invert: true });
    expect(moved.keys!.map((k) => k.t)).toEqual([10, 11, 12]);
    expect(maskAt(moved, 11)).toMatchObject({ y: 0.8, invert: true });
    expect(maskAt(moved, 11).x).toBeCloseTo(0.5, 9);
    expect(maskAt(moved, 10).y).toBe(base.y);
    // Editing exactly on a key replaces it (within half a frame).
    const onKey = editMaskAt(animated, 12.001, { ...maskAt(animated, 12), x: 0.9 });
    expect(onKey.keys!.map((k) => k.t)).toEqual([10, 12]);
    expect(maskAt(onKey, 12).x).toBe(0.9);
    // Without a playhead in the clip, geometry can't be keyed; shape/invert still change.
    const away = editMaskAt(animated, null, { ...maskAt(animated, 11), x: 0.1, shape: "rect" });
    expect(away.keys).toEqual(animated.keys);
    expect(away.shape).toBe("rect");
    const still = editMaskAt(base, 3, { ...base, x: 0.2 });
    expect(still).toEqual({ ...base, x: 0.2 });
  });

  it("removes keys, stops animating where the playhead is, and navigates", () => {
    expect(withoutMaskKey(animated, 10).keys!.map((k) => k.t)).toEqual([12]);
    const last = withoutMaskKey(withoutMaskKey(animated, 10), 12);
    expect(last.keys).toBeUndefined();
    expect(last.x).toBe(0.7); // where the remaining key had it
    const stopped = clearMaskAnimation(animated, 11);
    expect(stopped.keys).toBeUndefined();
    expect(stopped.x).toBeCloseTo(0.5, 9);
    expect(adjacentMaskKey(animated, 11, -1)).toBe(10);
    expect(adjacentMaskKey(animated, 11, 1)).toBe(12);
    expect(adjacentMaskKey(animated, 12, 1)).toBeUndefined();
    expect(adjacentMaskKey(animated, 11, 1, 0, 11.5)).toBeUndefined(); // outside the clip
  });

  it("validates stored keys and drives the GPU job by source time", () => {
    const raw = {
      ...base,
      keys: [
        { t: 4, x: 0.9, y: 0.5, w: 0.3, h: 0.3, rotation: 0, feather: 0 },
        { t: "x" },
        { t: 2, x: 99, y: 0.5, w: 0.3, h: 0.3, rotation: 0, feather: 0 },
        { t: 2.001, x: 0.1, y: 0.5, w: 0.3, h: 0.3, rotation: 0, feather: 0 }, // same key
      ],
    };
    const read = readMask(JSON.parse(JSON.stringify(raw)))!;
    expect(read.keys!.map((k) => [k.t, k.x])).toEqual([
      [2.001, 0.1],
      [4, 0.9],
    ]);
    const g = { ...NEUTRAL_GRADE, saturation: 0, mask: read };
    expect(readColorGrade(JSON.parse(JSON.stringify(g)))?.mask).toEqual(read);
    expect(gradeJobFor({ colorGrade: g }, 3)?.mask?.x).toBeCloseTo(0.5, 2);
    expect(gradeJobFor({ colorGrade: g }, 10)?.mask).toMatchObject({ x: 0.9 });
    expect(gradeJobFor({ colorGrade: g }, 3)?.mask?.keys).toBeUndefined();
  });

  it("eases or holds between keys, as chosen on the key the segment leaves", () => {
    const smooth = withMaskEase(animated, 10, "smooth");
    expect(smooth.keys![0]!.ease).toBe("smooth");
    // Slow out of the first key, through the middle at full speed, slow into the second.
    expect(maskAt(smooth, 10.5).x).toBeCloseTo(0.3 + 0.4 * 0.15625, 9);
    expect(maskAt(smooth, 11).x).toBeCloseTo(0.5, 9);
    expect(maskAt(smooth, 11.5).x).toBeCloseTo(0.3 + 0.4 * 0.84375, 9);
    expect(maskAt(smooth, 11.5).rotation).toBeCloseTo(90 * 0.84375, 9); // every value eases
    // Preview and export draw from the same GPU job.
    const g = { ...NEUTRAL_GRADE, saturation: 0, mask: smooth };
    expect(gradeJobFor({ colorGrade: g }, 10.5)?.mask?.x).toBeCloseTo(0.3 + 0.4 * 0.15625, 9);
    // Hold: stays put until the next key, then jumps.
    const held = withMaskEase(animated, 10, "hold");
    expect(maskAt(held, 11.99).x).toBe(0.3);
    expect(maskAt(held, 12).x).toBe(0.7);
    // Back to linear stores nothing; a time without a key changes nothing.
    expect(withMaskEase(smooth, 10, "linear").keys![0]).not.toHaveProperty("ease");
    expect(withMaskEase(animated, 11, "smooth")).toBe(animated);
    // Within half a frame of a key counts as that key.
    expect(withMaskEase(animated, 10.004, "hold").keys![0]!.ease).toBe("hold");
  });

  it("keeps a key's easing through edits and project round-trips, and drops bad values", () => {
    const smooth = withMaskEase(animated, 10, "smooth");
    const edited = editMaskAt(smooth, 10, { ...maskAt(smooth, 10), y: 0.2 });
    expect(edited.keys![0]).toMatchObject({ t: 10, y: 0.2, ease: "smooth" });
    expect(readMask(JSON.parse(JSON.stringify(smooth)))).toEqual(smooth);
    const bad = { ...animated, keys: animated.keys!.map((k) => ({ ...k, ease: "bounce" })) };
    expect(readMask(bad)!.keys![0]).not.toHaveProperty("ease");
    // A key added next to an eased one starts linear.
    expect(withMaskKey(smooth, 11).keys![1]).not.toHaveProperty("ease");
  });

  it("limits the number of keys", () => {
    let m: GradeMask = base;
    for (let i = 0; i < 200; i++) m = withMaskKey(m, i);
    expect(() => withMaskKey(m, 500)).toThrow(/200/);
    expect(withMaskKey(m, 5, { x: 0.1 }).keys).toHaveLength(200); // replacing is fine
  });
});
