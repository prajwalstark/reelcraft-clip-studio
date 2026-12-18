import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addItem, addTitle, fresh, patchItem, type Sequence } from "@/lib/sequence/model";
import { PasteAttributesDialog } from "./PasteAttributesDialog";

function seq(): Sequence {
  let s = fresh();
  s.assets = [
    {
      id: "cam",
      name: "cam.mp4",
      kind: "video",
      size: 1,
      lastModified: 1,
      duration: 30,
      origin: 0,
      width: 1920,
      height: 1080,
      hasAudio: true,
      peaks: [],
    },
  ];
  s = addItem(s, "cam", "V1", 0);
  s = addItem(s, "cam", "V1", 900);
  s = addItem(s, "cam", "V2", 0);
  s = patchItem(s, s.items[0]!.id, {
    keys: {
      x: [
        { f: 0, v: 0 },
        { f: 30, v: 1 },
      ],
    },
  });
  return addTitle(s, 0, { track: "V3" });
}
const mount = (s: Sequence, selected: string[], from = s.items[0]!) => {
  const onPaste = vi.fn(),
    onClose = vi.fn();
  render(
    <PasteAttributesDialog
      sequence={s}
      copied={{ item: from, name: "cam.mp4", fps: 30 }}
      selected={selected}
      onPaste={onPaste}
      onClose={onClose}
    />,
  );
  return { onPaste, onClose };
};
beforeEach(() => localStorage.clear());
afterEach(cleanup);

it("pastes the ticked settings to the selected clips", () => {
  const s = seq();
  const { onPaste } = mount(s, [s.items[1]!.id, s.items[2]!.id]);
  expect(screen.getByRole("dialog", { name: "Paste attributes" })).toBeTruthy();
  // A video clip offers no title settings.
  expect(screen.queryByLabelText(/Title style/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "None" }));
  fireEvent.click(screen.getByLabelText(/Position, scale & rotation/));
  fireEvent.click(screen.getByLabelText(/Stretch keyframes/));
  fireEvent.click(screen.getByRole("button", { name: "Paste to 2 clips" }));
  expect(onPaste).toHaveBeenCalledWith([s.items[1]!.id, s.items[2]!.id], ["transform"], true);
});

it("can target the source's track or every video clip, never the source itself", () => {
  const s = seq();
  const { onPaste } = mount(s, [s.items[0]!.id]);
  expect(screen.getByRole("button", { name: "Paste to 0 clips" })).toHaveProperty("disabled", true);
  expect(screen.getByText(/Ctrl\/⌘\/Shift-click several/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Every other clip on V1"));
  fireEvent.click(screen.getByRole("button", { name: "Paste to 1 clip" }));
  expect(onPaste.mock.calls[0]![0]).toEqual([s.items[1]!.id]);
  fireEvent.click(screen.getByLabelText("Every video-track clip"));
  fireEvent.click(screen.getByRole("button", { name: "Paste to 3 clips" }));
  expect(onPaste.mock.calls[1]![0]).toHaveLength(3);
});

it("disables settings no target can take, remembers choices and closes on Escape", () => {
  const s = seq();
  const title = s.items[3]!;
  const { onPaste, onClose } = mount(s, [title.id]);
  // Only a title is selected: fit, grade and look don't apply to it.
  expect(screen.getByLabelText(/^Fit/)).toHaveProperty("disabled", true);
  expect(screen.getByLabelText(/Colour wheels/)).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByLabelText(/^Opacity/));
  fireEvent.click(screen.getByRole("button", { name: "Paste to 1 clip" }));
  expect(onPaste.mock.calls[0]![1]).toEqual(["transform", "crop", "fades", "effects", "blend"]);
  expect(JSON.parse(localStorage.getItem("reelcraft.seq-paste-groups")!)).not.toContain("opacity");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(onClose).toHaveBeenCalled();
});
