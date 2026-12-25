// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Saved: what is kept shows even when its source is gone, and a story taken out by mistake comes back.

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SavedStory, SourceId } from "../news/types";
import { fakeStore, fakeStory } from "./fakeStore";
import { button, headlines, renderNews } from "./testRender";

afterEach(cleanup);

const saved: SavedStory[] = [
  { ...fakeStory("gov-uk", "Saved last", 200), sourceName: "GOV.UK", savedAt: 3 },
  {
    ...fakeStory("eff", "From a source that is gone", 900),
    source: "old-gazette" as SourceId,
    sourceName: "Old Gazette",
    savedAt: 2,
  },
  { ...fakeStory("eff", "Saved first", 1200), sourceName: "EFF", savedAt: 1 },
];

const open = (store = fakeStore({ saved })) => {
  renderNews(store);
  fireEvent.click(button("Saved"));
  return store;
};

describe("Saved", () => {
  it("lists the saved stories, a source no longer in the catalogue by the name saved with it", () => {
    open();
    expect(headlines()).toEqual(saved.map((s) => s.title));
    expect(screen.getByText("Old Gazette")).toBeTruthy();
  });

  it("keeps a removed story in its place, with Undo under the focus, until the view changes", () => {
    const store = open();
    const remove = button("Remove: From a source that is gone");
    remove.focus();
    fireEvent.click(remove);
    expect(store.get().saved).toHaveLength(2);
    expect(headlines()).toEqual(saved.map((s) => s.title));
    const undo = button("Undo: From a source that is gone");
    expect(document.activeElement).toBe(undo);
    fireEvent.click(undo);
    // Back with everything it had, its source's name above all: nothing else knows it.
    expect(store.get().saved[0]).toMatchObject({ ...saved[1], savedAt: expect.any(Number) });
    expect(headlines()).toEqual(saved.map((s) => s.title));

    fireEvent.click(button("Remove: Saved first"));
    fireEvent.click(button("Today"));
    fireEvent.click(button("Saved"));
    expect(headlines()).toEqual(["From a source that is gone", "Saved last"]);
  });

  it("tells a screen reader of every story taken out, not only of the first", () => {
    open();
    const status = within(screen.getByRole("main")).getByRole("status");
    const said = saved.map(({ title }) => {
      fireEvent.click(button(`Remove: ${title}`));
      return status.firstChild;
    });
    // The same words each time, so only new text in the region is heard.
    expect(new Set(said).size).toBe(saved.length);
    expect(status.textContent).toBe("Removed. Press again to undo.");
  });

  it("says how to save when nothing is, and why there is nothing when it can't be read", () => {
    open(fakeStore());
    expect(screen.getByText("Nothing saved yet.")).toBeTruthy();
    cleanup();
    open(fakeStore({ locked: { settings: false, saved: true } }));
    expect(screen.getByText(/couldn't read your saved stories/)).toBeTruthy();
    expect(screen.queryByText("Nothing saved yet.")).toBeNull();
  });
});
