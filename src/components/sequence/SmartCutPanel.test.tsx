import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addItem, fresh, patchItem, type Sequence } from "@/lib/sequence/model";
import type { Analysis } from "@/lib/sequence/smartcut-run";

const analyse = vi.fn();
vi.mock("@/lib/sequence/smartcut-run", async (orig) => {
  const real = await orig<typeof import("@/lib/sequence/smartcut-run")>();
  return { ...real, analyseClip: (...a: unknown[]) => analyse(...a) };
});
const { SmartCutPanel } = await import("./SmartCutPanel");

function seq(): Sequence {
  let s = fresh();
  s.assets = [
    {
      id: "cam",
      name: "talk.mp4",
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
  return patchItem(s, s.items[0]!.id, { frames: 150 }); // 5 s
}
const words = [
  { text: "Hello", start: 0.5, end: 0.9 },
  { text: "um", start: 1.0, end: 1.3 },
  { text: "world", start: 1.4, end: 1.8 },
  { text: "again", start: 3.5, end: 3.9 },
];

let s: Sequence;
const apply = vi.fn((edit: (s: Sequence) => Sequence) => {
  s = edit(s);
  return true;
});
const onPreview = vi.fn();
const mount = () =>
  render(
    <SmartCutPanel
      sequence={s}
      files={new Map([["cam", new File([], "talk.mp4")]])}
      clip={s.items[0]}
      apply={apply}
      onSeek={vi.fn()}
      onPreview={onPreview}
      onClose={vi.fn()}
    />,
  );
beforeEach(() => {
  s = seq();
  analyse.mockReset();
  apply.mockClear();
  onPreview.mockClear();
  localStorage.clear();
  analyse.mockImplementation((_s, c, _f, _o, done: (a: Analysis) => void) =>
    done({ itemId: c.id, sourceIn: 0, frames: 150, words, env: new Float32Array(0), duration: 5 }),
  );
});
afterEach(cleanup);

it("finds cuts, lets you untick some, and applies the rest as one edit", () => {
  mount();
  expect(screen.getByText(/talk\.mp4/)).toBeTruthy();
  act(() => fireEvent.click(screen.getByRole("button", { name: "Find cuts" })));
  const list = screen.getByRole("list", { name: "Proposed cuts" });
  // Lead-in, the um, the pause before "again", and the tail.
  expect(list.querySelectorAll("li")).toHaveLength(4);
  expect(screen.getByText(/Fillers · 1\/1/)).toBeTruthy();
  expect(onPreview).toHaveBeenLastCalledWith(
    expect.objectContaining({ itemId: s.items[0]!.id, ranges: expect.any(Array) }),
  );
  // Keep the filler.
  fireEvent.click(screen.getByLabelText(/Cut filler at/));
  expect(screen.getByRole("button", { name: "Apply 3 cuts" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Apply 3 cuts" }));
  expect(apply).toHaveBeenCalledTimes(1);
  // The clip is now in pieces that add up to less than 5 s.
  const total = s.items.reduce((t, c) => t + c.frames, 0);
  expect(total).toBeLessThan(150);
  expect(s.items.length).toBeGreaterThan(1);
});

it("re-plans instantly when settings change, without analysing again", () => {
  mount();
  act(() => fireEvent.click(screen.getByRole("button", { name: "Find cuts" })));
  fireEvent.click(screen.getByLabelText(/Filler words/));
  expect(screen.queryByText(/Fillers ·/)).toBeNull();
  expect(analyse).toHaveBeenCalledTimes(1);
});

it("explains clips it can't analyse", () => {
  s = { ...s, items: [] };
  mount();
  expect(screen.getByRole("alert").textContent).toMatch(/Select a clip with speech/);
  expect(screen.getByRole("button", { name: "Find cuts" })).toHaveProperty("disabled", true);
});
