import { describe, expect, it } from "vitest";
import { readTransitionStyle, transitionLabel, transitionLook } from "./transitions";

const W = 1600;
const H = 900;
const look = (
  k: Parameters<typeof transitionLook>[0],
  role: "in" | "out",
  t: number,
  e?: "left" | "right" | "top" | "bottom",
) => transitionLook(k, e, role, t, W, H);

describe("transition looks", () => {
  it("leaves cross dissolves to the clip's opacity", () => {
    expect(look("crossfade", "in", 0.3)).toEqual({ alpha: 1, dx: 0, dy: 0, scale: 1 });
    expect(look(undefined, "out", 0.3)).toEqual({ alpha: 1, dx: 0, dy: 0, scale: 1 });
  });

  it("dips: the outgoing picture fades to the colour, then the incoming one out of it", () => {
    expect(look("dip-black", "out", 0.25)).toMatchObject({ tint: { color: "#000", alpha: 0.5 } });
    expect(look("dip-black", "in", 0.25).hidden).toBe(true);
    expect(look("dip-black", "out", 0.75).hidden).toBe(true);
    expect(look("dip-white", "in", 0.75)).toMatchObject({ tint: { color: "#fff", alpha: 0.5 } });
    // Fully the colour at the middle, from either side.
    expect(look("dip-white", "out", 0.4999).tint!.alpha).toBeCloseTo(1, 3);
    expect(look("dip-white", "in", 0.5).tint!.alpha).toBe(1);
  });

  it("wipes reveal the incoming picture from its edge", () => {
    expect(look("wipe", "in", 0.25, "left").clip).toEqual({ rect: [0, 0, 400, 900] });
    expect(look("wipe", "in", 0.25, "right").clip).toEqual({ rect: [1200, 0, 400, 900] });
    expect(look("wipe", "in", 0.5, "top").clip).toEqual({ rect: [0, 0, 1600, 450] });
    expect(look("wipe", "in", 0.5, "bottom").clip).toEqual({ rect: [0, 450, 1600, 450] });
    expect(look("wipe", "out", 0.5).clip).toBeUndefined();
  });

  it("pushes move both pictures; slides only the incoming one", () => {
    expect(look("push", "in", 0.25, "left")).toMatchObject({ dx: -1200, dy: 0 });
    expect(look("push", "out", 0.25, "left")).toMatchObject({ dx: 400, dy: 0 });
    expect(look("push", "in", 0.5, "bottom")).toMatchObject({ dx: 0, dy: 450 });
    expect(look("push", "out", 0.5, "bottom")).toMatchObject({ dx: 0, dy: -450 });
    expect(look("slide", "in", 0.25, "right")).toMatchObject({ dx: 1200 });
    expect(look("slide", "out", 0.25, "right")).toMatchObject({ dx: 0, dy: 0 });
    // At the end the incoming picture is home.
    expect(look("push", "in", 1, "top")).toMatchObject({ dx: 0, dy: 0 });
  });

  it("irises open a circle from the centre; cross zooms push in through the cut", () => {
    const iris = look("iris", "in", 0.5).clip as { circle: number[] };
    expect(iris.circle[0]).toBe(800);
    expect(iris.circle[1]).toBe(450);
    expect(iris.circle[2]).toBeCloseTo(Math.hypot(W, H) / 4, 6);
    // At the end the circle covers the corners.
    expect((look("iris", "in", 1).clip as { circle: number[] }).circle[2]).toBeGreaterThanOrEqual(
      Math.hypot(W, H) / 2,
    );
    expect(look("zoom", "out", 0.5)).toMatchObject({ scale: 1.25, alpha: 1 });
    expect(look("zoom", "in", 0.5)).toMatchObject({ scale: 1.25, alpha: 0.5 });
    expect(look("zoom", "in", 1)).toMatchObject({ scale: 1, alpha: 1 });
  });

  it("validates stored styles and names them", () => {
    expect(readTransitionStyle({ kind: "push", edge: "top" })).toEqual({
      kind: "push",
      edge: "top",
    });
    expect(readTransitionStyle({ kind: "push", edge: "left" })).toEqual({ kind: "push" }); // default edge
    expect(readTransitionStyle({ kind: "iris", edge: "top" })).toEqual({ kind: "iris" }); // no edge
    expect(readTransitionStyle({ kind: "crossfade" })).toEqual({}); // the default
    expect(readTransitionStyle({ kind: "spin", edge: "up" })).toEqual({});
    expect(transitionLabel("wipe", "bottom")).toBe("Wipe from bottom");
    expect(transitionLabel(undefined)).toBe("Cross dissolve");
  });
});
