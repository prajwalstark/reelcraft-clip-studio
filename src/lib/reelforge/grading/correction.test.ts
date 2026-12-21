import { afterEach, describe, expect, it } from "vitest";
import type { Rgb } from "./looks";
import { gradeJobFor, setMatteView } from "./job";
import {
  NEUTRAL_GRADE,
  NEW_SECONDARY,
  applyColorGrade,
  gradeActive,
  gradeKept,
  primaryParams,
  qualifierWeight,
  readColorGrade,
  secondaryParams,
  toneCurve,
  toneTable,
  type ColorGrade,
  type Secondary,
} from "./primaries";

const grade = (p: Partial<ColorGrade>) => ({ ...NEUTRAL_GRADE, ...p });
const run = (g: ColorGrade, rgb: Rgb) =>
  applyColorGrade(rgb, primaryParams(g), null, g.secondary ? secondaryParams(g.secondary) : null);
const luma = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const grey = (v: number): Rgb => [v, v, v];
const sec = (p: Partial<Secondary>) => ({ ...NEW_SECONDARY, ...p });

describe("basic correction", () => {
  it("exposure scales light by stops", () => {
    expect(run(grade({ exposure: 1 }), grey(0.2))[0]).toBeCloseTo(0.4);
    expect(run(grade({ exposure: -1 }), grey(0.5))[0]).toBeCloseTo(0.25);
    expect(gradeActive(grade({ exposure: 0.5 }))).toBe(true);
  });
  it("shadows and highlights move their own end of the range most", () => {
    const up = (g: Partial<ColorGrade>, v: number) => run(grade(g), grey(v))[0] - v;
    expect(up({ shadows: 1 }, 0.25)).toBeGreaterThan(0.1);
    expect(up({ shadows: 1 }, 0.75)).toBeLessThan(0.05);
    expect(up({ highlights: -1 }, 0.75)).toBeLessThan(-0.1);
    expect(Math.abs(up({ highlights: -1 }, 0.25))).toBeLessThan(0.05);
    // Black and white stay put unless Blacks / Whites move them.
    expect(run(grade({ shadows: 1, highlights: -1 }), grey(0))[0]).toBeCloseTo(0);
    expect(run(grade({ shadows: 1, highlights: -1 }), grey(1))[0]).toBeCloseTo(1);
  });
  it("blacks and whites move or clip the end points", () => {
    expect(run(grade({ blacks: 1 }), grey(0))[0]).toBeCloseTo(0.15, 2);
    expect(run(grade({ blacks: -1 }), grey(0.1))[0]).toBeCloseTo(0, 2);
    expect(run(grade({ whites: -1 }), grey(1))[0]).toBeCloseTo(0.85, 2);
    expect(run(grade({ whites: 1 }), grey(0.9))[0]).toBeCloseTo(1, 2);
  });
  it("never reverses tones, at any setting", () => {
    for (const g of [
      { shadows: 1, blacks: -1 },
      { shadows: -1, blacks: 1 },
      { highlights: 1, whites: -1 },
      { highlights: -1, whites: 1 },
      { shadows: 1, highlights: -1, blacks: 1, whites: -1 },
    ]) {
      const t = toneTable(g)!;
      for (let i = 1; i < t.length; i++) expect(t[i]!).toBeGreaterThanOrEqual(t[i - 1]! - 1e-6);
    }
    expect(toneCurve({})).toBeNull();
  });
  it("keeps colour while changing tone", () => {
    const c: Rgb = [0.4, 0.2, 0.1];
    const out = run(grade({ shadows: 1 }), c);
    // An additive luma shift keeps the channel differences.
    expect(out[0] - out[2]).toBeCloseTo(c[0] - c[2], 5);
    expect(luma(out)).toBeGreaterThan(luma(c));
  });
  it("vibrance lifts muted colours more than vivid ones", () => {
    const g = grade({ vibrance: 1 });
    const muted: Rgb = [0.5, 0.45, 0.4],
      vivid: Rgb = [0.9, 0.1, 0.1];
    const spread = (c: Rgb) => Math.max(...c) - Math.min(...c);
    const mutedGain = spread(run(g, muted)) / spread(muted);
    const vividGain = spread(run(g, vivid)) / spread(vivid);
    expect(mutedGain).toBeGreaterThan(1.7);
    expect(vividGain).toBeLessThan(mutedGain);
    // Greys stay grey.
    const out = run(g, grey(0.5));
    expect(out[0]).toBeCloseTo(out[2]);
  });
});

describe("HSL secondary", () => {
  const green = sec({ hue: 1 / 3, hueWidth: 0.06, softness: 0.3 });
  it("selects the chosen hue range and not others, with a soft edge", () => {
    const q = secondaryParams(green);
    expect(qualifierWeight([0.2, 0.7, 0.2], q)).toBe(1);
    expect(qualifierWeight([0.8, 0.2, 0.2], q)).toBe(0); // red
    expect(qualifierWeight([0.2, 0.3, 0.8], q)).toBe(0); // blue
    // Yellow-green sits on the soft edge.
    const edge = qualifierWeight([0.4, 0.7, 0.2], q);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
    // Greys have no reliable hue: the saturation range leaves them out.
    expect(qualifierWeight(grey(0.5), q)).toBe(0);
  });
  it("limits by saturation and luma, wraps hue at red, and inverts", () => {
    const red = secondaryParams(sec({ hue: 0.99, hueWidth: 0.04, softness: 0 }));
    expect(qualifierWeight([0.8, 0.1, 0.15], red)).toBe(1); // hue ≈ 0.99
    expect(qualifierWeight([0.8, 0.15, 0.1], red)).toBe(1); // hue ≈ 0.01, across the seam
    const bright = secondaryParams(sec({ hueWidth: 0.5, lumLo: 0.6, softness: 0 }));
    expect(qualifierWeight([0.6, 0.9, 0.6], bright)).toBe(1);
    expect(qualifierWeight([0.1, 0.3, 0.1], bright)).toBe(0);
    const inv = secondaryParams({ ...green, invert: true });
    expect(qualifierWeight([0.8, 0.2, 0.2], inv)).toBe(1);
    expect(qualifierWeight([0.2, 0.7, 0.2], inv)).toBe(0);
  });
  it("adjusts only what's selected", () => {
    const g = grade({ secondary: { ...green, hueShift: 1 / 3, saturation: 0.5, lightness: 0.1 } });
    expect(gradeActive(g)).toBe(true);
    const leaf = run(g, [0.2, 0.7, 0.2]);
    // Green turned towards blue, less saturated, lighter.
    expect(leaf[2]).toBeGreaterThan(leaf[1]);
    expect(Math.max(...leaf) - Math.min(...leaf)).toBeLessThan(0.5);
    const skin: Rgb = [0.85, 0.6, 0.5];
    run(g, skin).forEach((v, i) => expect(v).toBeCloseTo(skin[i]!, 5));
  });
  it("is kept once added, active once it adjusts, and validated on load", () => {
    expect(gradeActive(grade({ secondary: green }))).toBe(false);
    expect(gradeKept(grade({ secondary: green }))).toBe(true);
    const back = readColorGrade({
      ...NEUTRAL_GRADE,
      exposure: 9,
      vibrance: 0.4,
      secondary: { ...green, hue: 1.25, satLo: 0.8, satHi: 0.2, saturation: 7, invert: "yes" },
    })!;
    expect(back.exposure).toBe(3);
    expect(back.vibrance).toBe(0.4);
    expect(back.secondary).toMatchObject({ hue: 0.25, satLo: 0.8, satHi: 0.8, saturation: 2 });
    expect(back.secondary!.invert).toBeUndefined();
    expect(readColorGrade({ ...NEUTRAL_GRADE, secondary: { hue: "green" } })).toBeNull();
  });
});

describe("matte view", () => {
  afterEach(() => setMatteView(null));
  const clip = { id: "c1", colorGrade: grade({ secondary: green() }) };
  function green() {
    return sec({});
  }
  it("shows only in previews of the chosen clip, and never in exports", () => {
    expect(gradeJobFor(clip, 0, true)).toBeNull(); // nothing adjusted yet, no matte
    setMatteView("c1");
    expect(gradeJobFor(clip, 0, true)?.matte).toBe(true);
    expect(gradeJobFor(clip, 0, false)).toBeNull();
    expect(gradeJobFor({ ...clip, id: "c2" }, 0, true)).toBeNull();
    const adjusted = { ...clip, colorGrade: grade({ secondary: sec({ saturation: 0 }) }) };
    expect(gradeJobFor(adjusted, 0, false)?.matte).toBe(false);
    expect(gradeJobFor(adjusted, 0, false)?.secondary?.saturation).toBe(0);
  });
});
