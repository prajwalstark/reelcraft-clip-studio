import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fresh, type Sequence } from "@/lib/sequence/model";
import type { Note } from "@/lib/sequence/notes";
import { NotesPanel } from "./NotesPanel";

const seqWith = (notes: Note[] | undefined): Sequence => ({ ...fresh(), name: "Talk", notes });
const mount = (s: Sequence, frame = 60, focus: string | null = null) => {
  const props = {
    change: vi.fn(),
    onSeek: vi.fn(),
    onAdd: vi.fn(),
    onClose: vi.fn(),
    onFocused: vi.fn(),
  };
  render(<NotesPanel sequence={s} frame={frame} focus={focus} {...props} />);
  return props;
};
afterEach(cleanup);

const two: Note[] = [
  { id: "a", frame: 30, text: "Cut the pause" },
  { id: "b", frame: 90, text: "Zoom in", done: true },
];

it("lists notes in time order and edits them as undoable changes", () => {
  const p = mount(seqWith(two));
  expect(screen.getByText("1 open · 1 done")).toBeTruthy();
  const field = screen.getByLabelText("Note at 00:01:00") as HTMLTextAreaElement;
  expect(field.value).toBe("Cut the pause");
  fireEvent.change(field, { target: { value: "Cut the long pause" } });
  expect(p.change).toHaveBeenLastCalledWith(
    [{ id: "a", frame: 30, text: "Cut the long pause" }, two[1]],
    "note-a",
  );
  fireEvent.click(screen.getAllByLabelText("Done")[0]!);
  expect(p.change.mock.lastCall![0][0]).toMatchObject({ id: "a", done: true });
  fireEvent.click(screen.getByLabelText("Delete note at 00:03:00"));
  expect(p.change.mock.lastCall![0]).toEqual([two[0]]);
  fireEvent.click(screen.getAllByRole("button", { name: "Move here" })[0]!);
  expect(p.change.mock.lastCall![0][0]).toMatchObject({ id: "a", frame: 60 });
});

it("jumps between notes and hides done ones on request", () => {
  const p = mount(seqWith(two), 60);
  fireEvent.click(screen.getByRole("button", { name: "Previous note" }));
  expect(p.onSeek).toHaveBeenLastCalledWith(30);
  fireEvent.click(screen.getByRole("button", { name: "Next note" }));
  expect(p.onSeek).toHaveBeenLastCalledWith(90);
  fireEvent.click(screen.getByRole("button", { name: "00:01:00" }));
  expect(p.onSeek).toHaveBeenLastCalledWith(30);
  fireEvent.click(screen.getByLabelText("Show done"));
  expect(screen.queryByLabelText("Note at 00:03:00")).toBeNull();
});

it("removing the last note clears the list, and an empty list explains what to do", () => {
  const p = mount(seqWith([two[0]!]));
  fireEvent.click(screen.getByLabelText("Delete note at 00:01:00"));
  expect(p.change).toHaveBeenLastCalledWith(undefined, undefined);
  cleanup();
  const q = mount(seqWith(undefined));
  expect(screen.getByText(/press N/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Download .txt" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: /＋ Note at 00:02:00/ }));
  expect(q.onAdd).toHaveBeenCalled();
});

it("focuses a newly added note", () => {
  const p = mount(seqWith(two), 60, "b");
  expect(document.activeElement).toBe(screen.getByLabelText("Note at 00:03:00"));
  expect(p.onFocused).toHaveBeenCalled();
});
