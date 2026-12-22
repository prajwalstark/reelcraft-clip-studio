import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GifDialog } from "./GifDialog";
import { addItem, fresh, type Sequence } from "@/lib/sequence/model";

function sequence(seconds: number): Sequence {
  const s = fresh();
  s.fps = 30;
  s.assets = [
    {
      id: "a",
      name: "a.mp4",
      kind: "video",
      duration: seconds,
      size: 1,
      lastModified: 0,
      origin: 0,
      width: 1920,
      height: 1080,
      hasAudio: false,
      peaks: [],
    },
  ];
  return addItem(s, "a", "V1", 0);
}
beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("GifDialog", () => {
  it("exports the whole sequence by default, with In to Out unavailable without marks", () => {
    const onExport = vi.fn();
    render(<GifDialog sequence={sequence(10)} onExport={onExport} onClose={vi.fn()} />);
    expect(screen.getByRole("radio", { name: /Whole sequence/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /In to Out/ })).toBeDisabled();
    expect(screen.getByText(/150 frames · 10 s · 480 × 270/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Export GIF" }));
    expect(onExport).toHaveBeenCalledWith({
      range: "all",
      size: 480,
      fps: 15,
      dither: true,
      loop: true,
    });
  });
  it("starts on the marked range and remembers the picture options", () => {
    const s = { ...sequence(10), markIn: 30, markOut: 89 };
    const onExport = vi.fn();
    const view = render(<GifDialog sequence={s} onExport={onExport} onClose={vi.fn()} />);
    expect(screen.getByRole("radio", { name: /In to Out/ })).toBeChecked();
    fireEvent.change(screen.getByLabelText("Size"), { target: { value: "320" } });
    fireEvent.change(screen.getByLabelText("Frame rate"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Loop forever/ }));
    expect(screen.getByText(/20 frames · 2\.0 s · 320 × 180/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Export GIF" }));
    expect(onExport).toHaveBeenLastCalledWith({
      range: "marks",
      size: 320,
      fps: 10,
      dither: true,
      loop: false,
    });
    view.unmount();
    render(<GifDialog sequence={sequence(10)} onExport={onExport} onClose={vi.fn()} />);
    expect(screen.getByLabelText("Size")).toHaveValue("320");
    expect(screen.getByLabelText("Frame rate")).toHaveValue("10");
    expect(screen.getByRole("checkbox", { name: /Loop forever/ })).not.toBeChecked();
  });
  it("blocks a GIF over the frame limit and explains how to shorten it", () => {
    render(<GifDialog sequence={sequence(60)} onExport={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Export GIF" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Frame rate"), { target: { value: "24" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/1440 frames .* over the 900-frame limit/);
    expect(screen.getByRole("button", { name: "Export GIF" })).toBeDisabled();
  });
  it("closes on Escape and Cancel", () => {
    const onClose = vi.fn();
    render(<GifDialog sequence={sequence(4)} onExport={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
