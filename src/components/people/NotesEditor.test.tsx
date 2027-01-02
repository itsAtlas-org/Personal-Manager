// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Somebody's notes being written and being read: what the form gets, the buttons, a paste, and what a
// contact file can't make the record show.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ipc", () => ({
  openUrl: vi.fn(async () => {}),
  getPref: vi.fn(async () => null),
  setPref: vi.fn(async () => {}),
}));

import type { NoteBlock } from "../../lib/types";
import { ThemeProvider } from "../../theme";
import { FormattedNotes } from "./FormattedNotes";
import { NotesEditor } from "./NotesEditor";

beforeAll(() => {
  // What jsdom doesn't lay out.
  const none = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 } as DOMRect;
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => none;
  document.elementFromPoint = () => null;
});
afterEach(cleanup);

function write(notes: string, blocks: NoteBlock[] = []) {
  const onChange = vi.fn();
  render(
    <ThemeProvider>
      <NotesEditor notes={notes} blocks={blocks} autoFocus onChange={onChange} />
    </ThemeProvider>,
  );
  const box = screen.getByRole("textbox", { name: /^Notes/ });
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  act(() => void fireEvent.keyDown(box, { key: "a", ctrlKey: true }));
  return { box, press, onChange };
}
const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls[fn.mock.calls.length - 1]?.[0];

describe("writing notes", () => {
  it("says nothing to the form until something changes", () => {
    const onChange = vi.fn();
    render(
      <ThemeProvider>
        <NotesEditor notes={"Likes tea\n\nand rain"} blocks={[]} autoFocus onChange={onChange} />
      </ThemeProvider>,
    );
    const box = screen.getByRole("textbox", { name: /^Notes/ });
    expect([...box.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
      "Likes tea",
      "",
      "and rain",
    ]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("gives the form the words and the formatting", () => {
    const { press, onChange } = write("Likes tea");
    press("Bold");
    expect(last(onChange)).toEqual({
      notes: "Likes tea",
      blocks: [{ text: "Likes tea", md: "**Likes tea**" }],
    });
    press("Bold");
    expect(last(onChange)).toEqual({ notes: "Likes tea", blocks: [] });
    press("Bulleted list");
    expect(last(onChange)).toEqual({
      notes: "- Likes tea",
      blocks: [{ text: "- Likes tea", md: "- Likes tea" }],
    });
  });

  it("keeps each pasted line a line, and never takes a page's HTML for it", () => {
    const { box, onChange } = write("x");
    const clipboardData = {
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? "1 Mill Lane\n\n# Leeds" : ""),
    };
    act(() => void fireEvent.paste(box, { clipboardData }));
    expect(last(onChange)).toEqual({ notes: "1 Mill Lane\n\n# Leeds", blocks: [] });
  });

  it("has a note's buttons and not a document's", () => {
    write("x");
    const bar = within(screen.getByRole("toolbar", { name: "Formatting" }));
    for (const name of ["Medium heading", "Italic", "Checklist", "Link"]) {
      expect(bar.getByRole("button", { name })).toBeTruthy();
    }
    for (const name of ["Table", "Find and replace", "Align", "Undo"]) {
      expect(bar.queryByRole("button", { name })).toBeNull();
    }
  });
});

describe("reading notes", () => {
  const read = (notes: string, blocks: NoteBlock[]) =>
    render(<FormattedNotes notes={notes} blocks={blocks} />).container;

  it("shows formatting where there is some and the rest as typed", () => {
    const shown = read("Likes\ntea **and**\n\nrain", [
      { text: "Likes", md: "## Likes" },
      { text: "tea **and**\n\nrain" },
    ]);
    expect(shown.querySelector("h2")?.textContent).toBe("Likes");
    expect(shown.querySelector("p")?.textContent).toBe("tea **and**\n\nrain\n");
  });

  it("shows the words alone when the formatting says something else, and never fetches", () => {
    const shown = read("Likes tea\n![x](https://example.com/x.png)", [
      { text: "Likes tea", md: "[Likes tea](https://example.com)" },
      { text: "![x](https://example.com/x.png)", md: "![x](https://example.com/x.png)" },
    ]);
    expect(shown.querySelector("a")).toBeNull();
    expect(shown.querySelector("img")).toBeNull();
    expect(shown.textContent).toContain("Likes tea");
  });
});
