// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole page over a fake PM: the numbers, the charts and what they say, the tables, going back, and what happens
// when there is nothing or PM won't say. Every figure is invented.

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkoutSession } from "../../../../src/kit/healthData";
import { HostError } from "../../../../src/kit/host";
import { ANSWER, HOLIDAY, MONTHS, MOODS, TODAY, TRIPS } from "../health/testing";
import { connectPm } from "../lib/pm";
import { memoryPm, refuse, type Answers, type MemoryPm } from "../testing";
import { boot, NO_ANSWER, NOT_FRAMED } from "./boot";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 2, 5, 9) });
});
afterEach(() => {
  act(() => void window.dispatchEvent(new Event("pagehide")));
  cleanup();
  connectPm(null);
  vi.useRealTimers();
});

const EMPTY = {
  first: null,
  last: null,
  sources: [],
  days: [],
  sessions: [],
  moods: [],
  moodNames: [],
};

/** The page with a week on it, unless `settings` say something else. */
async function open(
  settings: unknown = { span: "week" },
  answers: Answers = {},
): Promise<MemoryPm> {
  document.body.innerHTML = '<div id="root"></div>';
  const pm = await memoryPm({
    seed: settings === null ? {} : { settings },
    answers: {
      "theme.get": { vars: { "--pm-region": "en-GB" }, mode: "dark" },
      "health.read": ANSWER,
      ...answers,
    },
  });
  await act(async () => {
    await boot({ doc: document, win: window, connect: async () => pm.host });
    await pm.quiet();
  });
  return pm;
}
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const card = (name: string) => within(screen.getByRole("region", { name }));
const bars = (name: string) =>
  Array.from(screen.getByRole("region", { name }).querySelectorAll("[data-bar]")).map((b) =>
    b.getAttribute("data-bar"),
  );

/** What a body figure's tile says: its name, its value, and how that lies. */
const row = (key: string) =>
  Array.from(document.querySelectorAll(`[data-row="${key}"] span`))
    .filter((s) => s.children.length === 0 || s.querySelector(":scope > span > svg"))
    .map((s) => s.textContent)
    .filter(Boolean);

describe("the page", () => {
  it("says the week in numbers, each beside the week before", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("02-03 to 08-03");
    const short = Array.from(document.querySelectorAll("dl > div")).map((d) =>
      Array.from(d.children).map((c) => c.textContent),
    );
    expect(short).toEqual([
      ["Steps a day", "7,500", "7,000 the week before"],
      ["Sleep a night", "7 h"],
      ["Workouts", "155 min", "1 the week before"],
      ["Resting heart rate", "57 bpm", "60 bpm the week before"],
    ]);
    expect(screen.getByText(/^From Google Health and Strava\./)).toBeTruthy();
  });

  it("draws a bar for each day there is one, and says the one the arrow keys reach", async () => {
    await open();
    expect(bars("Movement")).toEqual(["2026-03-02", "2026-03-03", "2026-03-05"]);
    const chart = card("Movement").getByRole("group", { name: /^Steps, a chart/ });
    act(() => void fireEvent.keyDown(chart, { key: "ArrowRight" }));
    expect(card("Movement").getByText("10,000", { selector: "p" })).toBeTruthy();
    for (let n = 0; n < 2; n += 1) act(() => void fireEvent.keyDown(chart, { key: "ArrowRight" }));
    expect(card("Movement").getByText("Nothing known")).toBeTruthy();
    act(() => void fireEvent.keyDown(chart, { key: "Escape" }));
    expect(card("Movement").getByText("Average of a day")).toBeTruthy();
  });

  it("says a night's stages, and colours only the nights that have them", async () => {
    await open();
    const sleep = screen.getByRole("region", { name: "Sleep" });
    const night = sleep.querySelector('[data-place="2026-03-03"]') as Element;
    act(() => void fireEvent.pointerEnter(night));
    expect(card("Sleep").getByText("7 h, 23:30 to 07:00, naps 25 min")).toBeTruthy();
    expect(
      card("Sleep").getByText("Deep 1 h 30 min, Light 3 h 50 min, REM 1 h 40 min, awake 30 min"),
    ).toBeTruthy();
    expect(sleep.querySelector('[data-bar="2026-03-03"]')?.children).toHaveLength(3);
    expect(sleep.querySelector('[data-bar="2026-03-05"]')?.children).toHaveLength(1);
    expect(card("Sleep").getByText("Asleep, stages not known")).toBeTruthy();
  });

  it("lists the workouts with what their sources say", async () => {
    await open();
    const [run] = card("Workouts").getAllByRole("listitem");
    expect(run.textContent).toContain("Evening run");
    expect(run.textContent).toContain("Run, 55 min, 10 km, 151 bpm on average");
    expect(run.textContent).toContain("18:00");
    expect(run.textContent).toContain("Google Health, Strava");
  });

  it("another figure is a choice, and is kept", async () => {
    const pm = await open();
    await act(async () => {
      fireEvent.click(card("Body").getByRole("button", { name: /^Weight/ }));
      await pm.quiet();
    });
    expect(
      Array.from(document.querySelectorAll("[data-dot]")).map((d) => d.getAttribute("data-dot")),
    ).toEqual(["2026-03-02"]);
    expect(pm.storage.get("settings")?.value).toMatchObject({ body: "weight" });
    await act(async () => {
      fireEvent.click(card("Movement").getByRole("button", { name: "Distance" }));
      await pm.quiet();
    });
    expect(card("Movement").getByRole("group", { name: /^Distance, a chart/ })).toBeTruthy();
    expect(pm.storage.get("settings")?.value).toMatchObject({ movement: "distance" });
    expect(row("weight")).toEqual(["Weight", "70.4 kg", "Average of these days"]);
    expect(row("resting_heart_rate")).toEqual([
      "Resting heart rate",
      "57 bpm",
      "60 bpm the week before",
    ]);
  });

  it("says all of it as tables", async () => {
    await open({ span: "week", as: "table" });
    const rows = card("Sleep")
      .getAllByRole("row")
      .map((row) => Array.from(row.children).map((c) => c.textContent));
    expect(rows[0]).toEqual(["Day", "Asleep", "Deep", "Light", "REM", "Awake", "In bed", "Naps"]);
    expect(rows[2].slice(1)).toEqual([
      "7 h",
      "1 h 30 min",
      "3 h 50 min",
      "1 h 40 min",
      "30 min",
      "23:30 to 07:00",
      "25 min",
    ]);
    expect(document.querySelectorAll("[data-bar], [data-dot]")).toHaveLength(0);
  });

  it("goes back, and no further on than today", async () => {
    const pm = await open();
    expect(screen.getByRole("button", { name: "Later" })).toHaveProperty("disabled", true);
    await press("Earlier");
    await act(() => pm.quiet());
    expect(pm.of("health.read").map((c) => c.args)).toEqual([
      { from: "2026-02-23", to: "2026-03-09" },
      { from: "2026-02-16", to: "2026-03-02" },
    ]);
    expect(card("Workouts").getByText("Box fitness")).toBeTruthy();
    await press("Today");
    await act(() => pm.quiet());
    expect(screen.queryByRole("button", { name: "Today" })).toBeNull();
  });

  it("looks at a year month by month", async () => {
    await open({ span: "year" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("2026");
    expect(bars("Movement")).toEqual(["2026-02-01", "2026-03-01"]);
  });
});

describe("one day", () => {
  const months = { "health.read": MONTHS };
  /** What the day's line at the top names. */
  const outside = () =>
    Array.from(document.querySelectorAll("[data-out]")).map((o) =>
      Array.from(o.children)
        .map((c) => c.textContent)
        .filter(Boolean),
    );
  const ring = () => document.querySelector("[data-ring]")?.getAttribute("data-ring");

  it("is what the page opens with: the night, and what is done so far", async () => {
    await open(null, months);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Thursday, 5 March 2026");
    // A day that goes on isn't compared: how much a whole one has is said instead, and the ring is a part of it.
    const day = card("The day so far");
    expect(day.getByText("900")).toBeTruthy();
    expect(day.getByText("usually 7,867 in a whole day")).toBeTruthy();
    expect(ring()).toBe("11");
    const night = card("The night");
    expect(night.getByText("5 h 40 min")).toBeTruthy();
    expect(night.getByText("Below your usual range")).toBeTruthy();
    expect(night.getByText("Usually 6 h 25 min to 6 h 55 min")).toBeTruthy();
    expect(night.getByText("01:00 to 07:00")).toBeTruthy();
    expect(night.getByText("usually 00:00 to 07:00")).toBeTruthy();
    expect(
      Array.from(document.querySelectorAll("[data-stage]")).map((s) =>
        Array.from(s.children)
          .map((c) => c.textContent)
          .filter(Boolean),
      ),
    ).toEqual([
      ["Deep", "1 h 20 min", "usually 1 h 20 min"],
      ["Light", "2 h 40 min", "usually 3 h 40 min"],
      ["REM", "1 h 40 min", "usually 1 h 40 min"],
      ["Awake", "20 min"],
    ]);
  });

  it("names at the top what lies outside the person's usual, and nothing that is still counted", async () => {
    await open(null, months);
    expect(outside()).toEqual([
      ["Time asleep", "5 h 40 min", "Below your usual range"],
      ["Resting heart rate", "66 bpm", "Above your usual range"],
    ]);
    expect(screen.getByText("In your usual range: 1 of 3")).toBeTruthy();
  });

  it("puts each figure beside the person's own usual, and one without a usual alone", async () => {
    await open(null, months);
    expect(row("resting_heart_rate")).toEqual([
      "Resting heart rate",
      "66 bpm",
      "Above your usual range",
    ]);
    expect(row("breathing_rate")).toEqual(["Breathing rate", "14 a minute", "In your usual range"]);
    expect(row("weight")).toEqual(["Weight", "70 kg", "No usual range yet"]);
    // The chosen one's range stands over its chart, which has it as a band.
    expect(card("Body").getByText("56 bpm to 60 bpm")).toBeTruthy();
    await act(
      async () =>
        void fireEvent.click(document.querySelector('[data-row="breathing_rate"]') as Element),
    );
    expect(card("Body").getByText("13.5 a minute to 14.5 a minute")).toBeTruthy();
    // What is still being counted has no place among them.
    expect(row("steps")).toEqual([]);
    expect(screen.queryByText(/once it knows 7 days/)).toBeNull();
  });

  it("says what changed, and when the person slept", async () => {
    await open(null, months);
    expect(
      Array.from(document.querySelectorAll("[data-change]")).map((c) => c.textContent),
    ).toEqual(["Steps went up7,982 on average, 6,000 before"]);
    expect(document.querySelectorAll("[data-span]")).toHaveLength(14);
    // On average of these 14 nights, as the two dotted lines say beside the chart.
    expect(
      card("When you slept").getByText("To bed, on average").nextElementSibling?.textContent,
    ).toBe("00:03");
    expect(
      screen.getByRole("region", { name: "When you slept" }).querySelectorAll("[data-average]"),
    ).toHaveLength(2);
    act(
      () =>
        void fireEvent.pointerEnter(
          screen
            .getByRole("region", { name: "When you slept" })
            .querySelector('[data-place="2026-03-05"]') as Element,
        ),
    );
    expect(card("When you slept").getByText("01:00 to 07:00")).toBeTruthy();
  });

  it("compares a day that is over whole", async () => {
    const pm = await open(null, months);
    await press("Earlier");
    await act(() => pm.quiet());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Wednesday, 4 March 2026");
    const day = card("The day");
    expect(day.getByText("7,500")).toBeTruthy();
    expect(day.getByText("In your usual range")).toBeTruthy();
    expect(outside()).toEqual([]);
    expect(
      screen.getByText("Everything PM knows of this day is in your usual range."),
    ).toBeTruthy();
  });

  it("says all of it as tables too", async () => {
    await open({ as: "table" }, months);
    const cells = (name: string) =>
      card(name)
        .getAllByRole("row")
        .map((r) => Array.from(r.children).map((c) => c.textContent));
    expect(cells("Beside your usual").slice(0, 3)).toEqual([
      ["Figure", "This day", "Your usual range"],
      ["Time asleep", "5 h 40 min", "6 h 25 min to 6 h 55 min"],
      ["Resting heart rate", "66 bpm", "56 bpm to 60 bpm"],
    ]);
    expect(
      cells("When you slept")
        .slice(-2)
        .map((row) => row.slice(1)),
    ).toEqual([
      ["01:00", "07:00"],
      ["00:03", "07:00"],
    ]);
    expect(document.querySelectorAll("[data-bar], [data-span], [data-spark]")).toHaveLength(0);
  });

  it("knows no usual yet of a few days, and says so", async () => {
    await open(null);
    expect(screen.getByText(/once it knows 7 days of a figure/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
    // Weight isn't measured every day: the last one stands, with its day.
    expect(row("weight")).toEqual(["Weight", "70.4 kg", "Measured on Mon 2 Mar"]);
  });
});

describe("a day PM knows little of", () => {
  const without = (part: Partial<typeof MONTHS>) => ({ "health.read": { ...MONTHS, ...part } });

  it("says that the night isn't there yet, and that nothing is counted yet", async () => {
    await open(
      null,
      without({
        sessions: MONTHS.sessions.filter((s) => s.day !== TODAY),
        days: MONTHS.days.map((d) =>
          d.day === TODAY ? { day: TODAY, figures: { weight: 70 } } : d,
        ),
      }),
    );
    expect(card("The night").getByText(/^PM knows nothing of this night\./)).toBeTruthy();
    expect(card("The day so far").getByText(/^Nothing counted yet today\./)).toBeTruthy();
    expect(document.querySelector("[data-ring], [data-night]")).toBeNull();
  });

  it("names the day's workouts beside what was done", async () => {
    const run = ANSWER.sessions.find((s) => s.kind === "workout") as WorkoutSession;
    await open(null, without({ sessions: [{ ...run, day: TODAY }, ...MONTHS.sessions] }));
    expect(card("The day so far").getByText("Evening run, 55 min")).toBeTruthy();
  });
});

describe("with the person's trips", () => {
  const holiday = { "health.read": HOLIDAY, "trips.read": { left: TRIPS } };
  const beside = (name: string) =>
    Array.from(
      screen.getByRole("region", { name }).querySelectorAll<HTMLElement>("[data-beside]"),
    ).map((b) => [
      b.dataset.beside,
      ...Array.from(b.querySelectorAll("dd")).map((d) => d.textContent),
    ]);

  it("shows none until the switch is on, and then says where each day was", async () => {
    const pm = await open({ span: "week" }, holiday);
    expect(pm.of("trips.read")).toEqual([]);
    expect(document.querySelector("[data-trip]")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "Show my trips" }));
      await pm.quiet();
    });
    expect(pm.storage.get("settings")?.value).toMatchObject({ trips: true });
    const strips = screen.getByRole("region", { name: "Movement" }).querySelectorAll("[data-trip]");
    expect(Array.from(strips).map((s) => s.getAttribute("data-trip"))).toEqual(["Portugal"]);
    const chart = card("Movement").getByRole("group", { name: /^Steps, a chart/ });
    act(() => void fireEvent.keyDown(chart, { key: "ArrowRight" }));
    expect(card("Movement").getByText(/, Porto$/)).toBeTruthy();
  });

  it("puts the days away beside those at home, and opens a trip at its first week", async () => {
    const pm = await open({ span: "year", trips: true }, holiday);
    expect(
      card("Away and at home").getByText("An average day, of 9 days away and 54 at home."),
    ).toBeTruthy();
    expect(beside("Away and at home")[0]).toEqual(["steps", "Away13,833", "At home6,769"]);
    const trip = card("Your trips").getAllByRole("listitem");
    expect(trip).toHaveLength(1);
    expect(trip[0].textContent).toContain("7 days, Lisbon, Porto16,000 steps a day, ");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Portugal" }));
      await pm.quiet();
    });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("23-02 to 01-03");
  });

  it("says of one day where it was, and puts the trip beside the days before it", async () => {
    const pm = await open({ trips: true }, holiday);
    // At home again: the usual leaves the trip out, and what changed says how much of it there was.
    expect(document.querySelector("[data-where]")).toBeNull();
    expect(screen.getByText(/^Your usual leaves out the days away/)).toBeTruthy();
    expect(document.querySelector("[data-gone]")?.textContent).toBe(
      "Days you were away: 7 of the last 28, and 2 of the 84 before.",
    );
    for (let n = 0; n < 3; n += 1) {
      await press("Earlier");
      await act(() => pm.quiet());
    }
    expect(document.querySelector("[data-where]")?.textContent).toBe(
      "Porto · Portugal, day 7 of 7",
    );
    expect(beside("Portugal")[0].slice(0, 2)).toEqual(["steps", "Away16,000"]);
    expect(card("The day").getByText("Above your usual range")).toBeTruthy();
  });

  it("says all of it as tables too", async () => {
    await open({ span: "year", as: "table", trips: true }, holiday);
    const [head, steps] = card("Away and at home")
      .getAllByRole("row")
      .map((r) => Array.from(r.children).map((c) => c.textContent));
    expect([head, steps]).toEqual([
      ["Figure", "Away", "At home"],
      ["Steps", "13,833", "6,769"],
    ]);
  });

  it("says where trips come from when there are none, and why it may not know", async () => {
    await open({ trips: true }, { ...holiday, "trips.read": { left: [] } });
    expect(screen.getByRole("status").textContent).toContain("come from the Travel mod");
    cleanup();
    await open({ trips: true }, { ...holiday, "trips.read": refuse("MOD-2001") });
    expect(screen.getByRole("status").textContent).toContain("isn't allowed to read your trips");
    expect(card("The night")).toBeTruthy();
  });
});

describe("when there is nothing to show", () => {
  it("says how to get some, and where the last ones are", async () => {
    await open(undefined, { "health.read": EMPTY });
    expect(screen.getByText(/Open Settings, then Connectors/)).toBeTruthy();
    cleanup();
    const pm = await open(undefined, {
      "health.read": { ...EMPTY, first: "2024-05-01", last: "2024-06-02", sources: ["strava"] },
    });
    expect(screen.getByText("PM knows nothing of these days.")).toBeTruthy();
    await press("Go to 02-06-2024");
    await act(() => pm.quiet());
    expect(pm.of("health.read").pop()?.args).toEqual({ from: "2024-05-20", to: "2024-06-03" });
  });

  it("asks again when something changed, and takes everything away when it may not know", async () => {
    const pm = await open();
    pm.answer("health.read", refuse("MOD-2001"));
    await act(async () => {
      pm.emit("health.changed", {});
      await pm.quiet();
    });
    expect(screen.getByRole("alert").textContent).toContain("isn't allowed to see your figures");
    expect(document.querySelector("dl")).toBeNull();
    pm.answer("health.read", ANSWER);
    await press("Try again");
    await act(() => pm.quiet());
    expect(document.querySelector("dl")).toBeTruthy();
  });

  it("says why it can't start outside PM", async () => {
    for (const [error, text] of [
      [new HostError("not-framed", "x"), NOT_FRAMED],
      [new Error("x"), NO_ANSWER],
    ] as const) {
      document.body.innerHTML = '<div id="root"></div>';
      const env = { doc: document, win: window, connect: () => Promise.reject(error) };
      expect(await boot(env)).toBeNull();
      expect(document.body.textContent).toBe(text);
    }
  });
});

describe("with moods from Daylio", () => {
  const moods = { "health.read": MOODS };

  it("shows what was logged on the day, with its words and its note", async () => {
    await open(null, moods);
    const mood = card("Mood");
    const entries = mood.getAllByRole("listitem");
    expect(entries.map((e) => e.getAttribute("data-mood"))).toEqual(["5", "1"]);
    expect(entries[0].textContent).toBe("splendid20:05reading, garden");
    expect(entries[1].textContent).toBe("lowRainIt rained.\nAll day.");
    expect(screen.queryByRole("region", { name: "How your moods are spread" })).toBeNull();
    await press("Earlier");
    await press("Earlier");
    await press("Earlier");
    expect(card("Mood").getAllByRole("listitem")[0].textContent).toBe("meh21:30");
  });

  it("names the lines of the chart in the person's words, and the steps nobody used by number", async () => {
    await open({ span: "week" }, moods);
    const chart = card("Mood").getByRole("group");
    const lines = Array.from(chart.firstElementChild?.children ?? []).map((l) => l.textContent);
    expect(lines).toEqual(["low", "2", "meh", "pretty good", "splendid"]);
    fireEvent.keyDown(chart, { key: "Home" });
    expect(card("Mood").getByText("3 of 5")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "How your moods are spread" })).toBeNull();
  });

  it("says how they are spread in a year, and each weekday's average", async () => {
    await open({ span: "year" }, moods);
    const spread = card("How your moods are spread");
    const rows = (of: string) =>
      Array.from(document.querySelectorAll(`[${of}]`)).map((r) =>
        Array.from(r.children).flatMap((c) => c.textContent || []),
      );
    expect(rows("data-spread").map(([name]) => name)).toEqual([
      "splendid",
      "pretty good",
      "meh",
      "2",
      "low",
    ]);
    expect(rows("data-weekday").slice(0, 2)).toEqual([
      ["Mon", "3"],
      ["Tue", "4"],
    ]);
    expect(spread.getByText(/entries$/)).toBeTruthy();
  });

  it("says what goes with better days in a year, as a chart and as a table", async () => {
    const name = "What goes with better days";
    await open({ span: "year" }, moods);
    // No activity on most of them, so only the nights can be compared.
    expect(card(name).getByText(/^PM compared 1 thing that has enough days/)).toBeTruthy();
    cleanup();
    await open({ span: "year" }, { "health.read": { ...MOODS, moods: MOODS.moods.slice(0, 9) } });
    expect(card(name).getByText(/^There isn't enough to compare yet/)).toBeTruthy();
    cleanup();
    const garden = {
      "health.read": {
        ...MOODS,
        moods: MOODS.moods.map((m, n) =>
          n % 3 === 0
            ? { ...m, step: 5, activities: ["garden", "tea"] }
            : { ...m, step: 3, activities: n % 2 ? ["tea"] : ["office"] },
        ),
      },
    };
    await open({ span: "year" }, garden);
    const rows = card(name).getAllByRole("listitem");
    expect(rows[0].textContent).toMatch(/^garden5 of 5 on \d+ days with it, 3 on the others$/);
    expect(card(name).getByText(/^From \d+ days with a mood since/)).toBeTruthy();
    await press("Tables");
    expect(card(name).getAllByRole("row")[1].textContent).toMatch(/^garden53\d+$/);
    await press("Month");
    expect(screen.queryByRole("region", { name })).toBeNull();
  });

  it("has a table that says the same, and no card where nothing was logged", async () => {
    await open({ span: "week", as: "table" }, moods);
    const rows = card("Mood").getAllByRole("row");
    expect(rows.map((r) => r.textContent)).toContain("Thu 5 Mar3 of 52");
    cleanup();
    await open({ span: "week" });
    expect(screen.queryByRole("region", { name: "Mood" })).toBeNull();
  });
});
