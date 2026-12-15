import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_FRAMING, newProject } from "@/lib/reelforge/core";
import {
  activeClip,
  getState,
  importProjectJSON,
  seek,
  setRt,
  undo,
  useStore,
} from "@/lib/reelforge/store";
const trackMask = vi.fn();
vi.mock("@/lib/reelforge/grading/track-run", async (orig) => ({
  ...(await orig<typeof import("@/lib/reelforge/grading/track-run")>()),
  trackMask: (...a: unknown[]) => trackMask(...a),
}));
const { ColorGradePanel } = await import("./ColorGradePanel");
import { maskEditTarget, setMaskEditTarget } from "@/lib/reelforge/grading/mask-edit";
import { DEFAULT_MASK } from "@/lib/reelforge/grading/mask";

function Panel() {
  const c = useStore((s) => activeClip(s))!;
  return <ColorGradePanel clip={c} />;
}
const clip = () => activeClip(getState());

beforeEach(async () => {
  const p = {
    ...newProject(),
    source: {
      name: "s.mp4",
      size: 1,
      type: "video/mp4",
      lastModified: 0,
      duration: 10,
      width: 640,
      height: 360,
    },
    clips: [
      { id: "a", title: "A", start: 0, end: 5, framing: DEFAULT_FRAMING },
      { id: "b", title: "B", start: 5, end: 10, framing: DEFAULT_FRAMING },
    ],
  };
  await importProjectJSON({ text: async () => JSON.stringify(p) } as File);
});
afterEach(() => {
  cleanup();
  setMaskEditTarget(null);
});

it("edits primaries, applies to all clips, undoes and resets back to no grade", () => {
  render(<Panel />);
  const grade = () => getState().project.clips.map((c) => c.colorGrade);
  fireEvent.change(screen.getByRole("slider", { name: "Saturation" }), {
    target: { value: "1.4" },
  });
  expect(clip()!.colorGrade).toMatchObject({ saturation: 1.4 });
  // keyboard nudges the Gain puck toward red (right)
  fireEvent.keyDown(screen.getByRole("slider", { name: "Gain colour" }), { key: "ArrowRight" });
  expect(clip()!.colorGrade!.gain.x).toBeCloseTo(0.02);
  fireEvent.click(screen.getByRole("button", { name: "Apply to all" }));
  expect(grade()[1]).toMatchObject({ saturation: 1.4 });
  undo();
  expect(grade()[1]).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: /^Reset$/ }));
  expect(clip()!.colorGrade).toBeUndefined();
});

it("returning every control to neutral stores no grade at all", () => {
  render(<Panel />);
  const sat = screen.getByRole("slider", { name: "Saturation" });
  fireEvent.change(sat, { target: { value: "1.2" } });
  expect(clip()!.colorGrade).toBeDefined();
  fireEvent.change(sat, { target: { value: "1" } });
  expect(clip()!.colorGrade).toBeUndefined();
});

it("switches curve tabs and channels", () => {
  render(<Panel />);
  fireEvent.click(screen.getByRole("radio", { name: "r" }));
  expect(screen.getByRole("group", { name: /^r curve/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Hue vs Sat" }));
  expect(screen.getByRole("group", { name: /^hueSat curve/ })).toBeTruthy();
  expect(screen.getByText(/Raise a hue to saturate it/)).toBeTruthy();
});

it("adds a mask, edits it, opens it on the monitor, and removes it", () => {
  const { unmount } = render(<Panel />);
  fireEvent.change(screen.getByLabelText("Mask shape"), { target: { value: "ellipse" } });
  // A mask alone is kept (ready for the grade) and opens on the monitor.
  expect(clip()!.colorGrade?.mask).toEqual(DEFAULT_MASK);
  expect(maskEditTarget()).toBe("a");
  expect(screen.getByRole("button", { name: "Done editing" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.change(screen.getByRole("slider", { name: "Soft edge" }), { target: { value: "0" } });
  fireEvent.change(screen.getByRole("slider", { name: "Mask rotation" }), {
    target: { value: "30" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: /Invert/ }));
  fireEvent.change(screen.getByRole("slider", { name: "Saturation" }), { target: { value: "0" } });
  expect(clip()!.colorGrade).toMatchObject({
    saturation: 0,
    mask: { ...DEFAULT_MASK, feather: 0, rotation: 30, invert: true },
  });
  fireEvent.change(screen.getByLabelText("Mask shape"), { target: { value: "rect" } });
  expect(clip()!.colorGrade?.mask?.shape).toBe("rect");
  fireEvent.click(screen.getByRole("button", { name: "Done editing" }));
  expect(maskEditTarget()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit on monitor" }));
  expect(maskEditTarget()).toBe("a");
  // Leaving the panel ends on-monitor editing.
  unmount();
  expect(maskEditTarget()).toBeNull();
  render(<Panel />);
  fireEvent.change(screen.getByLabelText("Mask shape"), { target: { value: "none" } });
  expect(clip()!.colorGrade?.mask).toBeUndefined();
  expect(clip()!.colorGrade?.saturation).toBe(0);
});

it("animates the mask with keys at the playhead (source time)", () => {
  render(<Panel />);
  act(() => seek(1));
  fireEvent.change(screen.getByLabelText("Mask shape"), { target: { value: "ellipse" } });
  expect(screen.getByText("Not animated")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "◇ Add key" }));
  expect(clip()!.colorGrade!.mask!.keys!.map((k) => k.t)).toEqual([1]);
  // Later in the clip, moving the mask adds a key there.
  act(() => seek(3));
  fireEvent.change(screen.getByRole("slider", { name: "Mask X" }), { target: { value: "0.9" } });
  const mask = () => clip()!.colorGrade!.mask!;
  expect(mask().keys!.map((k) => [k.t, k.x])).toEqual([
    [1, DEFAULT_MASK.x],
    [3, 0.9],
  ]);
  expect(screen.getByRole("button", { name: "◆ Remove key" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Between keys the sliders show the in-between mask.
  act(() => seek(2));
  expect(screen.getByRole("slider", { name: "Mask X" })).toHaveValue(
    String((DEFAULT_MASK.x + 0.9) / 2),
  );
  // Easing is set on the key a segment leaves; the last key has nothing to ease into.
  expect(screen.queryByLabelText("Mask key easing")).toBeNull(); // not on a key
  act(() => seek(3));
  expect(screen.queryByLabelText("Mask key easing")).toBeNull();
  act(() => seek(1));
  fireEvent.change(screen.getByLabelText("Mask key easing"), { target: { value: "smooth" } });
  expect(mask().keys![0]!.ease).toBe("smooth");
  act(() => seek(1.5));
  expect(
    Number((screen.getByRole("slider", { name: "Mask X" }) as HTMLInputElement).value),
  ).toBeCloseTo(DEFAULT_MASK.x + (0.9 - DEFAULT_MASK.x) * 0.15625, 6);
  act(() => seek(1));
  fireEvent.change(screen.getByLabelText("Mask key easing"), { target: { value: "linear" } });
  expect(mask().keys![0]).not.toHaveProperty("ease");
  act(() => seek(2));
  // Navigation jumps the playhead to keys.
  fireEvent.click(screen.getByRole("button", { name: "Previous mask key" }));
  expect(getState().rt.time).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Next mask key" }));
  expect(getState().rt.time).toBe(3);
  fireEvent.click(screen.getByRole("button", { name: "◆ Remove key" }));
  expect(mask().keys!.map((k) => k.t)).toEqual([1]);
  // Outside the clip (0–5 s) the animated mask can't be edited.
  act(() => seek(7));
  expect(screen.getByRole("slider", { name: "Mask X" })).toBeDisabled();
  expect(screen.getByText(/Move the playhead over this clip/)).toBeInTheDocument();
  act(() => seek(2));
  fireEvent.click(screen.getByRole("button", { name: "Stop animating" }));
  expect(mask().keys).toBeUndefined();
  expect(screen.getByText("Not animated")).toBeInTheDocument();
});

it("tracks the mask forward from the playhead and writes keys", async () => {
  setRt({ file: new File([], "s.mp4") });
  trackMask.mockReset();
  // The subject drifts right across the clip, growing and turning; the tracker reports it.
  type Req = { from: number; to: number; follow: { scale: boolean; rotate: boolean } };
  trackMask.mockImplementation(async (req: Req) => ({
    points: Array.from({ length: 31 }, (_, i) => ({
      t: req.from + i / 10,
      x: 0.5 + i * 0.01,
      y: 0.45,
      s: req.follow.scale ? 1 + i / 60 : undefined,
      r: req.follow.rotate ? i / 3 : undefined,
    })),
    lost: null,
  }));
  render(<Panel />);
  act(() => seek(1));
  fireEvent.change(screen.getByLabelText("Mask shape"), { target: { value: "ellipse" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Track ▶" })));
  await waitFor(() => expect(clip()!.colorGrade!.mask!.keys).toBeDefined());
  const req = trackMask.mock.calls[0]![0] as Req & { rate: number };
  expect([req.from, req.to, req.rate]).toEqual([1, 5, 30]); // playhead → the clip's end
  // Size and rotation are followed by default.
  expect(req.follow).toEqual({ scale: true, rotate: true });
  const keys = clip()!.colorGrade!.mask!.keys!;
  expect(keys[0]).toMatchObject({ t: 1, x: 0.5, w: DEFAULT_MASK.w, rotation: 0 });
  expect(keys.at(-1)).toMatchObject({ t: 4, x: 0.8, rotation: 10 });
  expect(keys.at(-1)!.w).toBeCloseTo(DEFAULT_MASK.w * 1.5, 6);
  expect(keys.length).toBe(2); // a straight path needs only its ends
  // Backward goes to the clip's start; following can be limited to position.
  fireEvent.click(screen.getByRole("checkbox", { name: "Size" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Rotation" }));
  act(() => seek(3));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Track ◀" })));
  await waitFor(() => expect(trackMask).toHaveBeenCalledTimes(2));
  const back = trackMask.mock.calls[1]![0] as Req;
  expect([back.to, back.follow]).toEqual([0, { scale: false, rotate: false }]);
  fireEvent.click(screen.getByRole("checkbox", { name: "Size" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Rotation" }));
});
