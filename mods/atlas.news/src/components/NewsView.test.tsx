// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page as a person meets it: the first choice, the views, and the notices under them.

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { connectPm } from "../lib/pm";
import { showLinkFailure } from "../lib/links";
import { fakeSources, fakeStore, fakeStory } from "./fakeStore";
import { button, headlines, renderNews, sections } from "./testRender";

afterEach(() => {
  cleanup();
  connectPm(null);
});

const begun = { started: true, briefings: false, autoBriefings: false };
const notBegun = { ...begun, started: false, sources: [] };

describe("the first run", () => {
  it("starts with every topic on and briefings off, and hands over what was chosen in the page's order", () => {
    const store = fakeStore({ settings: notBegun });
    renderNews(store);
    // No header: there is nothing to look at yet.
    expect(screen.queryByRole("group", { name: "View" })).toBeNull();
    const world = screen.getByRole("switch", { name: "World" });
    fireEvent.click(world);
    fireEvent.click(screen.getByRole("switch", { name: "India" }));
    fireEvent.click(world);
    fireEvent.click(button("Start reading"));
    expect(store.asked).toEqual([
      ["begin", { topics: ["world", "uk", "tech", "ai"], briefings: false }],
    ]);
    expect(document.activeElement).toBe(screen.getByRole("main", { name: "Today" }));
  });

  it("can't start with no topic, and names the sources each topic brings", () => {
    renderNews(fakeStore({ settings: notBegun }));
    const topics = ["World", "UK", "India", "Tech", "AI"];
    for (const name of topics) fireEvent.click(screen.getByRole("switch", { name }));
    expect(button("Start reading")).toHaveProperty("disabled", true);
    expect(screen.getByText("TLDR Tech and EFF")).toBeTruthy();
  });

  it("isn't offered when the stored choices can't be read, because a new choice couldn't be kept", () => {
    renderNews(fakeStore({ settings: notBegun, locked: { settings: true, saved: false } }));
    expect(screen.queryByRole("button", { name: "Start reading" })).toBeNull();
    expect(screen.getByText(/couldn't read your choices/)).toBeTruthy();
  });

  it("isn't shown before storage was read, when nobody knows yet", () => {
    const store = fakeStore({ ready: false, settings: notBegun });
    renderNews(store);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.getByRole("main").textContent).toMatch(/^Opening/);
    act(() => store.set({ ready: true }));
    expect(button("Start reading")).toBeTruthy();
  });
});

describe("the header", () => {
  it("switches between the views", () => {
    renderNews(
      fakeStore({
        stories: [fakeStory("gov-uk", "New today", 2), fakeStory("gov-uk", "Out on day three", 70)],
      }),
    );
    expect(headlines()).toEqual(["New today"]);
    fireEvent.click(button("This week"));
    expect(headlines()).toEqual(["New today", "Out on day three"]);
    fireEvent.click(button("Saved"));
    expect(headlines()).toEqual([]);
    fireEvent.click(button("Sources"));
    expect(screen.getByRole("switch", { name: "GOV.UK" })).toBeTruthy();
  });

  it("offers the topics that have a source on, narrows to one, and goes back to All when it goes", () => {
    const store = fakeStore({
      settings: { ...begun, sources: ["global-voices", "gov-uk", "eff"] },
      stories: [fakeStory("global-voices", "A world story"), fakeStory("gov-uk", "A UK story")],
    });
    renderNews(store);
    const topics = () =>
      [...(screen.queryByRole("group", { name: "Topic" })?.children ?? [])].map(
        (b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`,
      );
    expect(topics()).toEqual(["All*", "World", "UK", "Tech"]);
    fireEvent.click(button("UK"));
    expect(sections()).toEqual(["UK"]);
    act(() => store.setSource("gov-uk", false));
    expect(topics()).toEqual(["All*", "World", "Tech"]);
    act(() => store.setSource("eff", false));
    expect(topics()).toEqual([]);
  });

  describe("when the feeds are read", () => {
    const story = fakeStory("gov-uk", "New today");
    const live = () =>
      screen
        .queryAllByRole("status")
        .map((s) => s.textContent)
        .join("");

    it("says how many are left, and reads out the start and the end of what Refresh did", () => {
      const store = fakeStore({ stories: [story] });
      const { sources } = store.get();
      renderNews(store);
      expect(screen.getByText("Checked 5 min ago")).toBeTruthy();
      expect(live()).toBe("");
      fireEvent.click(button("Refresh"));
      expect(store.asked).toEqual([["refresh"]]);
      expect(screen.getByText("Checking 7 sources…")).toBeTruthy();
      expect(live()).toBe("Checking your sources…");
      const reading = { ...sources.eff, loading: true };
      act(() => store.set({ sources: { ...sources, eff: reading } }));
      expect(screen.getByText("Checking 1 source…")).toBeTruthy();
      expect(live()).toBe("Checking your sources…");
      act(() => store.set({ sources }));
      expect(live()).toBe("Finished checking.");
      // One that News begins by itself is not read out, whatever was pressed before it.
      act(() => store.set({ sources: { ...sources, eff: reading } }));
      expect(live()).toBe("Finished checking.");
    });

    it.each([
      ["never read", null],
      ["read before", Date.now() - 20 * 60_000],
    ])("doesn't say that it checked when the internet is off: %s", (_, checkedAt) => {
      const sources = fakeSources({}, checkedAt);
      const store = fakeStore({ sources, internetOff: true });
      renderNews(store);
      expect(screen.getByText("Couldn't check")).toBeTruthy();
      fireEvent.click(button("Refresh"));
      act(() => store.set({ sources }));
      expect(live()).toMatch(/^Couldn't check\./);
    });

    it("doesn't say that it checked when there was nothing to ask, however often it is pressed", () => {
      const store = fakeStore({ stories: [story] });
      store.refresh = () => undefined;
      renderNews(store);
      const press = () => {
        fireEvent.click(button("Refresh"));
        expect(live()).toBe("Nothing to check yet.");
        return screen.getByRole("status").firstChild;
      };
      // New text each time, or a screen reader says nothing at the second press.
      expect(press()).not.toBe(press());
    });
  });
});

describe("the notices", () => {
  it("show what wasn't kept and a link that did not open, each until it is dismissed", () => {
    const store = fakeStore({ notice: "Your change wasn't saved." });
    renderNews(store);
    act(() => showLinkFailure("PM couldn't open that."));
    const notice = (text: string) =>
      screen.queryAllByRole("status").find((s) => s.textContent?.startsWith(text));
    fireEvent.click(notice("Your change")!.querySelector("button")!);
    expect(store.asked).toEqual([["dismissNotice"]]);
    expect(notice("Your change")).toBeUndefined();
    fireEvent.click(notice("PM couldn't")!.querySelector("button")!);
    expect(notice("PM couldn't")).toBeUndefined();
  });
});
