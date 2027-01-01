// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole page over a fake PM: the numbers, the charts and what they say, the tables, going back, and what happens
// when there is nothing or PM won't say. Every figure is invented.

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "../../../../src/kit/host";
import { ANSWER } from "../health/testing";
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

const EMPTY = { first: null, last: null, sources: [], days: [], sessions: [] };

async function open(settings?: unknown, answers: Answers = {}): Promise<MemoryPm> {
  document.body.innerHTML = '<div id="root"></div>';
  const pm = await memoryPm({
    seed: settings === undefined ? {} : { settings },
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
      fireEvent.change(card("Body").getByRole("combobox"), { target: { value: "weight" } });
      await pm.quiet();
    });
    expect(
      Array.from(document.querySelectorAll("[data-dot]")).map((d) => d.getAttribute("data-dot")),
    ).toEqual(["2026-03-02"]);
    expect(pm.storage.get("settings")?.value).toMatchObject({ body: "weight" });
  });

  it("says all of it as tables", async () => {
    await open({ as: "table" });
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
