// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Today and This week: what a section shows, what a story's line says and does, and which of the empty
// pages is shown when there is no story.

import { act, cleanup, createEvent, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { INTERNET_OFF } from "../lib/permissions";
import { connectPm } from "../lib/pm";
import type { SourceId, SourceState } from "../news/types";
import { memoryPm } from "../testing";
import { fakeSources, fakeStore, fakeStory } from "./fakeStore";
import { button, headlines, renderNews, sections } from "./testRender";

afterEach(() => {
  cleanup();
  connectPm(null);
});

const many = (n: number) =>
  Array.from({ length: n }, (_, i) => fakeStory("gov-uk", `Notice ${i + 1}`, 1 + i / 10));
const following = (...sources: SourceId[]) => ({
  started: true,
  sources,
  briefings: false,
  autoBriefings: false,
});
const page = () => screen.getByRole("main").textContent ?? "";

describe("the sections", () => {
  it("start with five stories, and show the rest with the focus on the first of them", () => {
    renderNews(fakeStore({ stories: [...many(8), fakeStory("eff", "A tech story")] }));
    expect(sections()).toEqual(["UK", "Tech"]);
    expect(headlines()).toHaveLength(6);
    fireEvent.click(button("Show 3 more in UK"));
    expect(headlines()).toHaveLength(9);
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Notice 6" }));
    expect(screen.queryByRole("button", { name: /^Show/ })).toBeNull();
  });

  it("start with twelve when one topic has the page, picked or the only one followed", () => {
    const store = fakeStore({ stories: many(15) });
    renderNews(store);
    fireEvent.click(button("UK"));
    expect(headlines()).toHaveLength(12);
    act(() => store.set({ settings: following("gov-uk") }));
    expect(headlines()).toHaveLength(12);
  });

  it("show a story two sources cover once, with a link to the other one", () => {
    renderNews(
      fakeStore({
        stories: [
          fakeStory("global-voices", "Harbour bridge between Aville and Btown reopens", 1),
          fakeStory("gov-uk", "Harbour bridge between Aville and Btown reopens to walkers", 2),
        ],
      }),
    );
    expect(headlines()).toEqual(["Harbour bridge between Aville and Btown reopens"]);
    const other = screen.getByRole("link", {
      name: "GOV.UK: Harbour bridge between Aville and Btown reopens to walkers",
    });
    expect(other.closest("p")?.textContent).toBe("Also in GOV.UK");
    // Both publishers' terms are owed a credit.
    expect(screen.getByText(/By Global Voices and its authors/)).toBeTruthy();
    expect(screen.getByText(/Open Government Licence v3.0\./)).toBeTruthy();
    expect(screen.queryByText(/Electronic Frontier Foundation/)).toBeNull();
  });
});

describe("a story", () => {
  it("opens through PM however it is clicked, and never moves the frame", async () => {
    const pm = await memoryPm({ answers: { "shell.openLink": null } });
    const story = fakeStory("gov-uk", "A notice");
    renderNews(fakeStore({ stories: [story] }));
    const link = screen.getByRole("link", { name: "A notice" });
    const events = [
      createEvent.click(link),
      createEvent.click(link, { ctrlKey: true }),
      createEvent.click(link, { shiftKey: true }),
      new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }),
    ];
    for (const event of events) {
      fireEvent(link, event);
      expect(event.defaultPrevented).toBe(true);
    }
    await act(() => pm.settle());
    expect(pm.of("shell.openLink").map((c) => c.args)).toEqual(
      events.map(() => ({ url: story.url })),
    );
    // A dragged link that is dropped on the page would open there.
    expect(link.getAttribute("draggable")).toBe("false");
    // The right button is the menu's.
    fireEvent(link, new MouseEvent("auxclick", { button: 2, bubbles: true, cancelable: true }));
    await act(() => pm.settle());
    expect(pm.of("shell.openLink")).toHaveLength(events.length);
  });

  it("says why in the notice when PM won't open it", async () => {
    const pm = await memoryPm({
      answers: { "shell.openLink": { refuse: { code: "MOD-3001", message: "Too many links." } } },
    });
    renderNews(fakeStore({ stories: [fakeStory("gov-uk", "A notice")] }));
    fireEvent.click(screen.getByRole("link", { name: "A notice" }));
    await act(() => pm.settle());
    expect(screen.getByText("Too many links.")).toBeTruthy();
    fireEvent.click(button("Dismiss"));
  });

  it("names its author only when there is one", () => {
    renderNews(
      fakeStore({
        stories: [
          fakeStory("gov-uk", "Unsigned", 1),
          fakeStory("eff", "Signed", 2, { author: "Dee Example", excerpt: "How it begins…" }),
        ],
      }),
    );
    const line = (title: string) =>
      screen.getByRole("link", { name: title }).closest("li")?.querySelector("p")?.textContent;
    expect(line("Unsigned")).toBe("GOV.UK · 1 h ago");
    expect(line("Signed")).toBe("EFF · Dee Example · 2 h ago");
    // A date cut at its hyphen doesn't read as one.
    expect(screen.getByText("2 h ago").className).toBe("whitespace-nowrap");
    expect(screen.getByText("How it begins…")).toBeTruthy();
  });

  it("is saved and taken out again by one button that keeps the focus", () => {
    const store = fakeStore({ stories: [fakeStory("gov-uk", "A notice")] });
    renderNews(store);
    const save = button("Save: A notice");
    save.focus();
    fireEvent.click(save);
    expect(save.getAttribute("aria-pressed")).toBe("true");
    expect(save.getAttribute("aria-label")).toBe("Saved: A notice");
    fireEvent.click(save);
    expect(store.asked.map(([name]) => name)).toEqual(["save", "unsave"]);
    expect(document.activeElement).toBe(button("Save: A notice"));
  });

  it("has no Save when the saved stories can't be read", () => {
    renderNews(
      fakeStore({
        stories: [fakeStory("gov-uk", "A notice")],
        locked: { settings: false, saved: true },
      }),
    );
    expect(screen.queryByRole("button", { name: /^Save:/ })).toBeNull();
  });
});

describe("with nothing to show", () => {
  const states = (state: Partial<SourceState>): Record<SourceId, SourceState> =>
    fakeSources({ "gov-uk": state, eff: state }, null);
  const settings = following("gov-uk", "eff");

  it("points to Sources when none is on", () => {
    renderNews(fakeStore({ settings: following() }));
    expect(page()).toMatch(/^No source is on\./);
    fireEvent.click(button("Open Sources"));
    expect(document.activeElement).toBe(screen.getByRole("main", { name: "Sources" }));
  });

  it("says it is fetching the first stories, from the moment the page is up", () => {
    const store = fakeStore({ settings, sources: states({}) });
    renderNews(store);
    expect(page()).toBe("Fetching your first stories…Reading GOV.UK and EFF.");
    act(() => store.set({ sources: states({ loading: true }) }));
    expect(page()).toBe("Fetching your first stories…Reading GOV.UK and EFF.");
  });

  it("doesn't call the day quiet while a source is still being read", () => {
    const sources = fakeSources({ eff: { loading: true } });
    renderNews(fakeStore({ settings, sources }));
    expect(page()).toBe("Nothing in the last 24 hours so far.Still reading EFF.");
  });

  it("offers the week after a quiet day, and owns up to a source it couldn't read", () => {
    const sources = fakeSources({ eff: { error: "EFF answered with an error (500)." } });
    renderNews(fakeStore({ settings, sources, stories: [fakeStory("gov-uk", "On Monday", 70)] }));
    expect(page()).toMatch(/^Nothing in the last 24 hours\..*News couldn't read EFF the last time/);
    fireEvent.click(button("Show this week"));
    expect(headlines()).toEqual(["On Monday"]);
  });

  it("gives every reason once when no source could be read, and Refresh, and says how that goes", () => {
    const failed = states({ error: "PM is offline." });
    const store = fakeStore({ settings, sources: failed });
    renderNews(store);
    const main = within(screen.getByRole("main"));
    expect(page()).toBe("News couldn't read any of your sources.PM is offline.Refresh");
    expect(screen.getByText("Couldn't check")).toBeTruthy();
    const status = main.getByRole("status");
    const refresh = main.getByRole("button", { name: "Refresh" });
    refresh.focus();
    fireEvent.click(refresh);
    expect(store.asked).toEqual([["refresh"]]);
    // The old reasons are gone while it reads again, and so is the button the focus was on.
    expect(page()).toBe("Fetching your first stories…Reading GOV.UK and EFF.");
    expect(document.activeElement).toBe(screen.getByRole("main"));
    act(() => store.set({ sources: failed }));
    // Said in the same region, so a screen reader hears that it failed again.
    expect(status.textContent).toBe("News couldn't read any of your sources.PM is offline.");
    expect(status.isConnected).toBe(true);
  });

  it("says once that the internet is off, and nothing that sounds as if waiting would help", () => {
    const store = fakeStore({ settings, sources: states({}), internetOff: true });
    renderNews(store);
    expect(page()).toBe(INTERNET_OFF);
    fireEvent.click(button("This week"));
    expect(page()).toBe(INTERNET_OFF);
    fireEvent.click(button("Saved"));
    expect(page()).not.toContain(INTERNET_OFF);
    fireEvent.click(button("Today"));
    // It stays while News asks again, and goes with the first answer.
    act(() => store.set({ sources: states({ loading: true }) }));
    expect(page()).toBe(INTERNET_OFF);
    act(() => store.set({ internetOff: false }));
    expect(page()).toBe("Fetching your first stories…Reading GOV.UK and EFF.");
  });

  it("with the internet off, doesn't call a day quiet that it couldn't read", () => {
    const sources = fakeSources({ eff: { checkedAt: null } });
    renderNews(fakeStore({ settings, sources, internetOff: true }));
    expect(page()).toBe(
      `${INTERNET_OFF}News has nothing from the last 24 hours.This week may have something.Show this week`,
    );
    fireEvent.click(button("UK"));
    expect(page()).toContain("News has nothing on UK from the last 24 hours.");
    fireEvent.click(button("Show this week"));
    expect(page()).toContain("News has nothing on UK from the last 7 days.");
  });

  it("leaves the focus on Refresh when there was nothing to ask", () => {
    const store = fakeStore({ settings, sources: states({ error: "PM is offline." }) });
    store.refresh = () => undefined;
    renderNews(store);
    const refresh = within(screen.getByRole("main")).getByRole("button", { name: "Refresh" });
    refresh.focus();
    fireEvent.click(refresh);
    expect(document.activeElement).toBe(refresh);
  });

  it("speaks only of the topic that was picked", () => {
    const sources = fakeSources({ eff: { error: "EFF answered with an error (500)." } });
    renderNews(fakeStore({ settings, sources }));
    fireEvent.click(button("UK"));
    expect(page()).toMatch(
      /^Nothing on UK in the last 24 hours\.This week may have something\.Show/,
    );
    fireEvent.click(button("Tech"));
    expect(page()).toMatch(/^News couldn't read EFF\./);
  });
});

it("keeps the old stories up when the internet is off", () => {
  renderNews(fakeStore({ internetOff: true, stories: [fakeStory("eff", "From before")] }));
  expect(screen.getAllByText(INTERNET_OFF)).toHaveLength(1);
  expect(headlines()).toEqual(["From before"]);
  expect(page()).not.toContain("couldn't read");
});

it("keeps the old stories up when a source fails, and says which", () => {
  const sources = fakeSources({
    eff: { error: "EFF answered with an error (500)." },
    pib: { error: "PM couldn't reach it." },
  });
  renderNews(fakeStore({ sources, stories: [fakeStory("eff", "From before")] }));
  expect(headlines()).toEqual(["From before"]);
  expect(page()).toContain("News couldn't read Press Information Bureau and EFF the last time");
  fireEvent.click(button("See why in Sources"));
  expect(screen.getByText("PM couldn't reach it.")).toBeTruthy();
});
