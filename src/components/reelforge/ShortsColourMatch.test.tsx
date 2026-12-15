import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_FRAMING, newProject, type Clip } from "@/lib/reelforge/core";
import { NEUTRAL_GRADE } from "@/lib/reelforge/grading/primaries";
import { getState, importProjectJSON, setRt, undo } from "@/lib/reelforge/store";

/** A flat frame of one colour, plus a little spread so the curves have something to fit. */
const frame = (r: number, g: number, b: number) => {
  const px = new Uint8ClampedArray(64 * 4);
  for (let i = 0; i < 64; i++) {
    const k = (i - 32) / 2;
    px.set([r + k, g + k, b + k, 255], i * 4);
  }
  return px;
};
const sampleVideo = vi.fn();
const sampleImage = vi.fn();
vi.mock("@/lib/reelforge/grading/sample", async (orig) => {
  const real = await orig<typeof import("@/lib/reelforge/grading/sample")>();
  return {
    ...real,
    sampleVideo: (...a: unknown[]) => sampleVideo(...a),
    sampleImage: (...a: unknown[]) => sampleImage(...a),
  };
});
const { ShortsColourMatch } = await import("./ShortsColourMatch");

const clip = (id: string, title: string, start: number, end: number): Clip => ({
  id,
  title,
  start,
  end,
  framing: DEFAULT_FRAMING,
});

beforeEach(async () => {
  sampleVideo.mockReset();
  // The first clip (0–10 s) is dim and blue; the second (20–30 s) bright and warm.
  sampleVideo.mockImplementation(async (_f, times: number[]) =>
    times.map((t) => (t < 15 ? frame(60, 70, 110) : frame(190, 150, 110))),
  );
  sampleImage.mockReset();
  sampleImage.mockResolvedValue([frame(120, 120, 120)]);
  const project = {
    ...newProject(),
    source: {
      name: "t.mp4",
      size: 1,
      type: "video/mp4",
      lastModified: 0,
      duration: 60,
      width: 640,
      height: 360,
    },
    clips: [
      clip("a", "Interview", 0, 10),
      { ...clip("b", "", 20, 30), colorGrade: { ...NEUTRAL_GRADE, saturation: 1.2 } },
    ],
  };
  await importProjectJSON({ text: async () => JSON.stringify(project) } as File);
  setRt({ file: new File([], "t.mp4") });
});
afterEach(cleanup);
const byId = (id: string) => getState().project.clips.find((c) => c.id === id)!;
const mean = (c: Clip, k: "r" | "g" | "b", x: number) =>
  c.colorGrade!.curves[k]!.reduce((best, p) =>
    Math.abs(p[0] - x) < Math.abs(best[0] - x) ? p : best,
  )[1];

it("matches a clip to another clip of the short as one undo step", async () => {
  render(<ShortsColourMatch clip={byId("a")} />);
  const select = screen.getByLabelText("Match to");
  expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
    "Clip 2 · 00:20.00–00:30.00",
    "A still image…",
  ]);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Match colour" })));
  await waitFor(() => expect(byId("a").colorGrade).toBeDefined());
  // Both clips are sampled across their own stretch of the source.
  const times = sampleVideo.mock.calls.map((c) => c[1] as number[]);
  expect(times[0]!.every((t) => t > 0 && t < 10)).toBe(true);
  expect(times[1]!.every((t) => t > 20 && t < 30)).toBe(true);
  // The dim blue shot is pushed toward the bright warm one: red lifted more than blue.
  const a = byId("a");
  expect(mean(a, "r", 60 / 255)).toBeGreaterThan(0.6);
  expect(mean(a, "b", 110 / 255)).toBeLessThan(mean(a, "r", 60 / 255));
  expect(byId("b").colorGrade!.saturation).toBe(1.2); // the reference is untouched
  act(() => undo());
  expect(byId("a").colorGrade).toBeUndefined();
});

it("matches to a still image, and explains a missing source", async () => {
  const { unmount } = render(<ShortsColourMatch clip={byId("a")} />);
  fireEvent.change(screen.getByLabelText("Match to"), { target: { value: "__still__" } });
  const png = new File(["x"], "ref.png", { type: "image/png" });
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Reference image"), { target: { files: [png] } }),
  );
  await waitFor(() => expect(byId("a").colorGrade).toBeDefined());
  expect(sampleImage.mock.calls[0]![0]).toBe(png);
  unmount();

  setRt({ file: null });
  render(<ShortsColourMatch clip={byId("b")} />);
  expect(screen.getByRole("button", { name: "Match colour" })).toBeDisabled();
  expect(screen.getByText("Reload the source video to match colour.")).toBeInTheDocument();
});
