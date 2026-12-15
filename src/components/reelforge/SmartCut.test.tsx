import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_FRAMING, newProject, type Clip } from "@/lib/reelforge/core";
import { getState, importProjectJSON, setRt, undo } from "@/lib/reelforge/store";
import type { Heard } from "@/lib/sequence/smartcut-run";

const analyse = vi.fn();
vi.mock("@/lib/sequence/smartcut-run", async (orig) => {
  const real = await orig<typeof import("@/lib/sequence/smartcut-run")>();
  return { ...real, analyseRange: (...a: unknown[]) => analyse(...a) };
});
const { SmartCut } = await import("./SmartCut");

const words = [
  { text: "Hello", start: 0.5, end: 0.9 },
  { text: "um", start: 1.0, end: 1.3 },
  { text: "world", start: 1.4, end: 1.8 },
  { text: "again", start: 4.5, end: 4.9 },
];

async function load(clip: Clip) {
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
    clips: [clip],
  };
  await importProjectJSON({ text: async () => JSON.stringify(project) } as File);
  setRt({ file: new File([], "t.mp4") });
}
const current = () => getState().project.clips[0]!;
const mount = () => render(<SmartCut clip={current()} />);

beforeEach(async () => {
  analyse.mockReset();
  analyse.mockImplementation((_f, _s, _e, _o, done: (h: Heard) => void) =>
    done({ words, env: new Float32Array(0), duration: 5 }),
  );
  await load({ id: "c", title: "Short", start: 10, end: 15, framing: DEFAULT_FRAMING });
});
afterEach(cleanup);

it("analyses the clip's own stretch, and applies the chosen cuts in source seconds", () => {
  mount();
  act(() => fireEvent.click(screen.getByRole("button", { name: "Find cuts" })));
  expect(analyse.mock.calls[0]!.slice(1, 3)).toEqual([10, 15]);
  const list = screen.getByRole("list", { name: "Proposed cuts" });
  expect(list.querySelectorAll("li")).toHaveLength(3); // lead-in, the um, the pause
  fireEvent.click(screen.getByLabelText(/Cut filler at/)); // keep the um
  fireEvent.click(screen.getByRole("button", { name: "Apply 2 cuts" }));
  const cuts = current().cuts!;
  expect(cuts).toHaveLength(2);
  expect(cuts[0]![0]).toBe(10); // the lead-in, from the clip's start
  expect(cuts.every(([a, b]) => a >= 10 && b <= 15)).toBe(true);
  // The clip's trim is untouched; Undo takes the cuts away again.
  expect([current().start, current().end]).toEqual([10, 15]);
  act(() => undo());
  expect(current().cuts).toBeUndefined();
});

it("shows removed stretches and restores them", async () => {
  cleanup();
  await load({
    id: "c",
    title: "Short",
    start: 10,
    end: 15,
    framing: DEFAULT_FRAMING,
    cuts: [[11, 12]],
  });
  mount();
  expect(screen.getByText(/1 stretch removed · 5.0 s → 4.0 s/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Restore all" }));
  expect(current().cuts).toBeUndefined();
});

it("needs the source video", () => {
  cleanup();
  setRt({ file: null });
  mount();
  expect(screen.getByRole("button", { name: "Find cuts" })).toHaveProperty("disabled", true);
});
