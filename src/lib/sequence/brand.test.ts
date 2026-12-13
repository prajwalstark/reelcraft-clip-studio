import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { captionsToTitles } from "./autocaptions";
import {
  DEFAULT_KIT,
  brandPreset,
  brandTitle,
  createKit,
  deleteKit,
  getKit,
  getKits,
  kitFamily,
  logoPlacement,
  readKit,
  saveKit,
  type BrandKit,
} from "./brand";
import { addItem, fresh, parseSequence } from "./model";
import { DEFAULT_TITLE, PRESETS, familyOf, readTitle } from "./titles";

const kit = (over: Partial<BrandKit> = {}): BrandKit =>
  readKit({
    ...DEFAULT_KIT,
    id: "k1",
    name: "My channel",
    addedAt: 1,
    colors: { text: "#fff8e1", primary: "#1a237e", accent: "#ffca28", outline: "#000000" },
    font: "serif",
    ...over,
  })!;

describe("readKit", () => {
  it("keeps a valid kit and repairs bad values", () => {
    expect(kit()).toMatchObject({
      name: "My channel",
      font: "serif",
      colors: { primary: "#1a237e" },
    });
    const k = readKit({
      id: "x",
      name: "n".repeat(100),
      colors: { text: "red", primary: "#ABCDEF" },
      font: "comic",
      logoCorner: "middle",
      logoSize: 9,
      logoOpacity: 0,
      fontFile: { name: "a.woff2", blob: "not a blob" },
    })!;
    expect(k.name).toHaveLength(60);
    expect(k.colors).toEqual({ ...DEFAULT_KIT.colors, primary: "#abcdef" });
    expect([k.font, k.logoCorner, k.logoSize, k.logoOpacity]).toEqual([
      "sans",
      "top-right",
      0.5,
      0.1,
    ]);
    expect(k.fontFile).toBeUndefined();
    expect(readKit({ name: "no id" })).toBeNull();
  });
});

describe("applying a kit", () => {
  it("gives titles the kit's font and colours, keeping size, layout and animation", () => {
    const t = {
      ...DEFAULT_TITLE,
      size: 0.2,
      background: "#ffffff",
      outline: 0.1,
      animIn: { type: "rise" as const, duration: 1 },
    };
    const out = brandTitle(t, kit());
    expect(out).toMatchObject({
      font: "serif",
      color: "#fff8e1",
      background: "#1a237e",
      outlineColor: "#000000",
      size: 0.2,
      animIn: { type: "rise", duration: 1 },
    });
    expect(out.brandFont).toBeUndefined();
    expect(brandTitle({ ...DEFAULT_TITLE }, kit()).background).toBeNull(); // no box stays no box
    // With its own font file, titles use it (by family name) with the built-in as fallback.
    const withFont = kit({ fontFile: { name: "Brand.woff2", blob: new Blob(["x"]) } });
    const branded = brandTitle({ ...DEFAULT_TITLE }, withFont);
    expect(branded.brandFont).toBe(kitFamily(withFont));
    expect(familyOf(branded)).toBe(`"ReelBrand k1", "Instrument Serif", Georgia, serif`);
    expect(readTitle(branded)!.brandFont).toBe("ReelBrand k1");
    expect(readTitle({ ...branded, brandFont: "Comic Sans" })!.brandFont).toBeUndefined();
  });
  it("colours presets: boxes in the primary colour, labels in the accent", () => {
    const lower = brandPreset(PRESETS.find((p) => p.id === "lower")!.title, kit());
    expect([lower.background, lower.color]).toEqual(["#1a237e", "#fff8e1"]);
    const label = brandPreset(PRESETS.find((p) => p.id === "label")!.title, kit());
    expect([label.background, label.color]).toEqual(["#ffca28", "#0b0d12"]);
    expect(brandPreset(PRESETS[0]!.title, kit()).font).toBe("serif");
  });
  it("styles auto-captions", () => {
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
    const cues = [{ id: "c", start: 1, end: 2, text: "Hello there" }];
    const r = captionsToTitles(
      s,
      cues,
      { look: "boxed", reveal: "line", track: "V3", start: 0, end: 600, replace: true },
      (t) => brandTitle(t, kit()),
    );
    expect(r.sequence.items.at(-1)!.title).toMatchObject({
      font: "serif",
      background: "#1a237e",
      caption: true,
    });
  });
  it("places the logo in its corner at its size", () => {
    const frame = { width: 1920, height: 1080 };
    const p = logoPlacement({ logoCorner: "top-right", logoSize: 0.1 }, frame, {
      width: 400,
      height: 200,
    });
    // 192 px wide, 96 px tall, 43.2 px from the top and right edges.
    expect(p.x * 1920).toBeCloseTo(1920 - 43.2 - 96);
    expect(p.y * 1080).toBeCloseTo(43.2 + 48);
    expect(400 * Math.min(1920 / 400, 1080 / 200) * p.scale).toBeCloseTo(192);
    const bl = logoPlacement({ logoCorner: "bottom-left", logoSize: 0.1 }, frame, {
      width: 400,
      height: 200,
    });
    expect([bl.x * 1920, bl.y * 1080].map((v) => Math.round(v))).toEqual([139, 989]);
  });
});

describe("the kit library", () => {
  it("creates, saves, lists and deletes kits in this browser", async () => {
    const a = await createKit("  ");
    expect(a.name).toBe("My brand");
    const b = await saveKit({
      ...(await createKit("Second")),
      colors: { ...DEFAULT_KIT.colors, accent: "#123456" },
    });
    expect(getKits().map((k) => k.name)).toEqual(["My brand", "Second"]);
    expect(getKit(b.id)!.colors.accent).toBe("#123456");
    await deleteKit(a.id);
    expect(getKits().map((k) => k.id)).toEqual([b.id]);
  });
  it("projects remember their kit by id", () => {
    const s = { ...fresh(), brandKitId: "abc-123" };
    expect(parseSequence(JSON.parse(JSON.stringify(s))).brandKitId).toBe("abc-123");
    expect(
      parseSequence({ ...JSON.parse(JSON.stringify(s)), brandKitId: "<bad>" }).brandKitId,
    ).toBeUndefined();
  });
});
