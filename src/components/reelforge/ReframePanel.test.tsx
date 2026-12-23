import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_FRAMING, newProject, type Clip } from "@/lib/reelforge/core";
import { getState, importProjectJSON, setRt, undo } from "@/lib/reelforge/store";
import type { ReframeAnalysis } from "@/lib/reelforge/reframe-analyse";

const analyse = vi.fn();
vi.mock("@/lib/reelforge/reframe-analyse", async (orig) => {
  const real = await orig<typeof import("@/lib/reelforge/reframe-analyse")>();
  return { ...real, analyseReframe: (...a: unknown[]) => analyse(...a) };
});
const { AutoReframe, FocusControls } = await import("./ReframePanel");

const face = (x: number) => ({ kind: "face" as const, x, y: 0.4, w: 0.08, h: 0.12, score: 0.9 });
// A face on the left until 13 s, then a cut to a face on the right.
const analysis: ReframeAnalysis = {
  samples: Array.from({ length: 26 }, (_, i) => ({
    t: 10 + i / 5,
    detections: [face(10 + i / 5 < 13 ? 0.25 : 0.75)],
    interest: null,
  })),
  cuts: [13],
  width: 1920,
  height: 1080,
};

async function load(clip: Clip) {
  const project = {
    ...newProject(),
    source: {
      name: "t.mp4",
      size: 1,
      type: "video/mp4",
      lastModified: 0,
      duration: 60,
      width: 1920,
      height: 1080,
    },
    clips: [clip],
  };
  await importProjectJSON({ text: async () => JSON.stringify(project) } as File);
  setRt({ file: new File([], "t.mp4"), time: 10 });
}
const current = () => getState().project.clips[0]!;

beforeEach(async () => {
  analyse.mockReset();
  analyse.mockResolvedValue(analysis);
  await load({
    id: "c",
    title: "Short",
    start: 10,
    end: 15,
    framing: { ...DEFAULT_FRAMING, aspect: "9:16", fit: "fit" },
  });
});
afterEach(cleanup);

it("analyses the clip, switches to a crop and stores a path that cuts with the picture", async () => {
  render(<AutoReframe clip={current()} />);
  fireEvent.click(screen.getByRole("button", { name: "Analyse clip" }));
  await waitFor(() => expect(current().reframe).toBeDefined());
  expect(analyse.mock.calls[0]![0]).toMatchObject({ start: 10, end: 15, follow: "subject" });
  expect(current().framing.fit).toBe("fill");
  const keys = current().reframe!.keys;
  expect(keys[0]!.x).toBeCloseTo(0.25, 2);
  expect(keys.at(-1)!.x).toBeCloseTo(0.75, 2);
  expect(keys.some((k) => k.t === 13)).toBe(true);
  expect(await screen.findByText(/Followed faces 100% .* 1 scene cut/)).toBeTruthy();
  // One undo step takes the whole analysis away.
  act(() => undo());
  expect(current().reframe).toBeUndefined();
  expect(current().framing.fit).toBe("fit");
});

it("reports a failed analysis", async () => {
  analyse.mockRejectedValue(new Error("This browser can't decode the video track."));
  render(<AutoReframe clip={current()} />);
  fireEvent.click(screen.getByRole("button", { name: "Analyse clip" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/can't decode/);
  expect(current().reframe).toBeUndefined();
});

it("sets a keyframe at the playhead from Focus X while a path exists", async () => {
  await load({
    id: "c",
    title: "Short",
    start: 10,
    end: 15,
    framing: { ...DEFAULT_FRAMING, aspect: "9:16" },
    reframe: {
      keys: [
        { t: 10, x: 0.3, y: 0.5 },
        { t: 15, x: 0.3, y: 0.5 },
      ],
    },
  });
  setRt({ time: 12 });
  const set = vi.fn();
  render(<FocusControls clip={current()} set={set} />);
  fireEvent.change(screen.getByLabelText("Focus X"), { target: { value: "1" } });
  expect(set).not.toHaveBeenCalled();
  const keys = current().reframe!.keys;
  expect(keys).toHaveLength(3);
  expect(keys[1]).toMatchObject({ t: 12, y: 0.5 });
  // Focus X = 1 puts the crop against the right edge.
  expect(keys[1]!.x).toBeCloseTo(1 - 0.3164 / 2, 3);
});

it("turns the path off", async () => {
  await load({
    id: "c",
    title: "Short",
    start: 10,
    end: 15,
    framing: { ...DEFAULT_FRAMING, aspect: "9:16" },
    reframe: { keys: [{ t: 10, x: 0.3, y: 0.5 }] },
  });
  render(<AutoReframe clip={current()} />);
  expect(screen.getByText("On · 1 key")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
  expect(current().reframe).toBeUndefined();
});
