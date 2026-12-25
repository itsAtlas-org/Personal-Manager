// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The briefing panel in each of its states, and that what a model wrote is never shown without the
// stories it came from and the words that say it can be wrong.

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DAY, type Briefing, type NewsState, type SourceId } from "../news/types";
import { fakeStore, fakeStory } from "./fakeStore";
import { button, renderNews, sections } from "./testRender";

afterEach(cleanup);

const STORIES = [
  fakeStory("gov-uk", "First notice", 1),
  fakeStory("gov-uk", "Second notice", 2),
  fakeStory("eff", "A tech story", 3),
  fakeStory("pib", "A release", 3),
];
const written = (more: Partial<Briefing> = {}): Briefing => ({
  writtenAt: Date.now(),
  model: "example-model",
  read: 23,
  cutShort: false,
  points: [
    { topic: "uk", text: "The government announced two things.", refs: STORIES.slice(0, 2) },
    { topic: "tech", text: "A court asked for less.", refs: [STORIES[2]] },
  ],
  ...more,
});
const on = { ...fakeStore().get().settings, briefings: true };
const withBriefings = (more: Partial<NewsState> = {}) =>
  fakeStore({ settings: on, stories: STORIES, ...more });
const panel = () => screen.getByRole("region", { name: /briefing/ });
const said = () => within(panel()).getByRole("status").textContent;

describe("the briefing panel", () => {
  it("is there only when briefings are on, and not on a page narrowed to one topic", () => {
    const store = withBriefings();
    renderNews(store);
    expect(sections()[0]).toBe("Today's briefing");
    fireEvent.click(button("UK"));
    expect(sections()).toEqual(["UK"]);
    fireEvent.click(button("All"));
    act(() => store.setBriefings(false));
    expect(sections()[0]).toBe("UK");
  });

  it("asks for the briefing of the view it is in, and keeps the focus on its button until it is done", () => {
    const store = withBriefings();
    renderNews(store);
    fireEvent.click(button("This week"));
    const write = button("Write this week's briefing");
    write.focus();
    fireEvent.click(write);
    expect(store.asked).toEqual([["writeBriefing", "week"]]);
    act(() => store.set({ writing: "week" }));
    expect(said()).toMatch(/^Writing this week's briefing\. .* Stay in News until it is ready/);
    fireEvent.click(button("Writing…"));
    expect(store.asked).toHaveLength(1);
    act(() => store.set({ writing: null, briefings: { day: null, week: written() } }));
    expect(said()).toBe("This week's briefing is ready.");
    expect(document.activeElement).toBe(button("Write again"));
  });

  it("won't ask with fewer stories a model may read than a briefing needs, and says so", () => {
    // Two of the four are left: one model-readable story too few, whatever else there is.
    renderNews(withBriefings({ stories: STORIES.slice(1) }));
    expect(button("Write today's briefing")).toHaveProperty("disabled", true);
    expect(panel().textContent).toContain(
      "needs at least 3 stories from Global Voices, GOV.UK, EFF or arXiv in the last 24 hours. There are 2 now.",
    );
  });

  it("doesn't suggest that waiting helps when no source a briefing is written from is on", () => {
    const settings = { ...on, sources: ["pib", "tldr-tech"] as SourceId[] };
    renderNews(withBriefings({ settings, stories: [STORIES[3]] }));
    expect(button("Write today's briefing")).toHaveProperty("disabled", true);
    expect(panel().textContent).toContain(
      "written from Global Voices, GOV.UK, EFF or arXiv, and none of them is on. Turn one on under Sources.",
    );
    expect(panel().textContent).not.toContain("at least 3 stories");
  });

  it("credits the sources it was written from, also when their stories have left the page", () => {
    const briefings = { day: written(), week: null };
    const store = withBriefings({ briefings, stories: [STORIES[3]] });
    renderNews(store);
    const credits = () => screen.getByRole("contentinfo").textContent;
    expect(credits()).toMatch(/Open Government Licence v3\.0.*PIB copyright policy.*CC BY 4\.0/);
    expect(credits()).toContain("The text under a headline");
    act(() => store.set({ stories: [] }));
    expect(credits()).toMatch(/Open Government Licence v3\.0.*CC BY 4\.0/);
    expect(credits()).not.toContain("The text under a headline");
    // Without the briefing there is nothing to credit.
    act(() => store.setBriefings(false));
    expect(screen.queryByRole("contentinfo")).toBeNull();
  });

  it("shows each point with its topic and its stories, and says who wrote it and that it can be wrong", () => {
    const store = withBriefings({ briefings: { day: written(), week: null } });
    renderNews(store);
    const points = [...panel().querySelectorAll("li")].map((li) => li.textContent);
    expect(points).toEqual([
      "UKThe government announced two things.GOV.UK, GOV.UK",
      "TechA court asked for less.EFF",
    ]);
    const ref = screen.getByRole("link", { name: "GOV.UK: Second notice" });
    expect(ref.getAttribute("href")).toBe(STORIES[1].url);
    expect(panel().textContent).toMatch(
      /Written by AI \(example-model\) at .+ from 23 stories\. It can be wrong, so open the story/,
    );
    expect(panel().textContent).not.toContain("the end of this briefing is missing");
    act(() =>
      store.set({ briefings: { day: written({ cutShort: true, model: "" }), week: null } }),
    );
    expect(panel().textContent).toContain("the end of this briefing is missing");
    expect(panel().textContent).toContain("Written by AI at ");
  });

  it("doesn't call an old briefing today's, and dates it", () => {
    const writtenAt = new Date(2026, 0, 5, 9, 12).getTime();
    renderNews(withBriefings({ briefings: { day: written({ writtenAt }), week: null } }));
    expect(sections()[0]).toBe("The last briefing");
    expect(panel().textContent).toContain("on 05-01-2026 at ");
    expect(button("Write today's briefing")).toBeTruthy();
  });

  it("keeps the old briefing when writing a new one failed, in the view it failed in", () => {
    const briefings = {
      day: written(),
      week: written({ writtenAt: Date.now() - DAY }),
    };
    const briefingError = { span: "day" as const, text: "The model didn't answer." };
    const store = withBriefings({ briefings, briefingError });
    renderNews(store);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("The model didn't answer.");
    // In the page's ink: the red falls short of 4.5:1 on the panel in the light themes.
    expect(alert.style.color).toBe("");
    expect(panel().textContent).toContain("The government announced two things.");
    fireEvent.click(button("This week"));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
