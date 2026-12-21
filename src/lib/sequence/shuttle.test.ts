import { describe, expect, it } from "vitest";
import { addItem, fresh, patchItem, type Sequence } from "./model";
import {
  adjacentEdit,
  editPoints,
  nextShuttle,
  reversed,
  shuttleAudible,
  shuttleFrame,
  shuttleLabel,
} from "./shuttle";

function seq(): Sequence {
  let s = fresh();
  s.assets = [
    {
      id: "cam",
      name: "cam.mp4",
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
  ];
  s = addItem(s, "cam", "V1", 0);
  s = patchItem(s, s.items[0]!.id, { frames: 100 });
  s = addItem(s, "cam", "V2", 40);
  return patchItem(s, s.items[1]!.id, { frames: 30 });
}

describe("shuttle", () => {
  it("L and J double the speed up to 8× each way; K stops", () => {
    const press = (keys: string) =>
      [...keys].reduce((v, k) => nextShuttle(v, k as "j" | "k" | "l"), 0);
    expect(press("l")).toBe(1);
    expect(press("ll")).toBe(2);
    expect(press("llll")).toBe(8);
    expect(press("lllll")).toBe(8);
    expect(press("j")).toBe(-1);
    expect(press("jjj")).toBe(-4);
    expect(press("jjjjj")).toBe(-8);
    // The other direction starts again at normal speed; K stops from anywhere.
    expect(press("lllj")).toBe(-1);
    expect(press("jjl")).toBe(1);
    expect(press("lllk")).toBe(0);
    // From slow motion, L or J goes to normal speed.
    expect(nextShuttle(0.25, "l")).toBe(1);
    expect(nextShuttle(-0.25, "j")).toBe(-1);
  });

  it("is heard from ½× to 4× either way, and labelled", () => {
    expect([0.25, 0.5, 1, 2, 4, 8, -1, -4, -8].map(shuttleAudible)).toEqual([
      false,
      true,
      true,
      true,
      true,
      false,
      true,
      true,
      false,
    ]);
    expect([0, 1, 2, -1, -8, 0.25, -0.25].map(shuttleLabel)).toEqual([
      "",
      "",
      "▶▶ 2×",
      "◀◀ 1×",
      "◀◀ 8×",
      "▶▶ ¼×",
      "◀◀ ¼×",
    ]);
  });

  it("maps elapsed time to frames and stops at either end", () => {
    // Forward at 2× from 1 s: after 0.5 s it's at 2 s.
    expect(shuttleFrame(1, 0.5, 2, 30, 300)).toEqual({ frame: 60, ended: false });
    expect(shuttleFrame(9, 0.6, 2, 30, 300)).toEqual({ frame: 299, ended: true });
    // Backward from the end of frame 30 (1 s + 1 frame): frame 30 shows first.
    expect(shuttleFrame(31 / 30, 0, -1, 30, 300)).toEqual({ frame: 30, ended: false });
    expect(shuttleFrame(31 / 30, 1 / 30, -1, 30, 300)).toEqual({ frame: 29, ended: false });
    expect(shuttleFrame(1, 0.25, -4, 30, 300)).toEqual({ frame: 0, ended: true });
    // Slow motion: ¼ speed for 2 s moves half a second.
    expect(shuttleFrame(0, 2, 0.25, 30, 300)).toEqual({ frame: 15, ended: false });
  });

  it("reverses audio samples", () => {
    expect([...reversed(new Float32Array([1, 2, 3, 4]))]).toEqual([4, 3, 2, 1]);
    expect(reversed(new Float32Array(0)).length).toBe(0);
  });

  it("finds edit points on every track for the up and down arrows", () => {
    const s = seq();
    expect(editPoints(s)).toEqual([0, 40, 70, 100]);
    expect(adjacentEdit(s, 0, 1)).toBe(40);
    expect(adjacentEdit(s, 40, 1)).toBe(70);
    expect(adjacentEdit(s, 50, -1)).toBe(40);
    // The sequence end is shown as its last frame.
    expect(adjacentEdit(s, 70, 1)).toBe(99);
    expect(adjacentEdit(s, 99, 1)).toBeUndefined();
    expect(adjacentEdit(s, 0, -1)).toBeUndefined();
    expect(editPoints(fresh())).toEqual([0]);
  });
});
