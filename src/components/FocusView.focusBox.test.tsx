// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A preference typed into the focus box that ends on a day: it is asked about like any change, with the day, and
// nothing is kept before the yes.

import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ask = vi.fn();
const decide = vi.fn<(ids: number[], yes: boolean) => Promise<{ result: "done"; id: number }[]>>(
  async (ids) => ids.map((id) => ({ result: "done", id })),
);
const value = "I am in Paris";
const ends_on = "2099-01-02";

vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    listProjectOverviews: vi.fn(async () => []),
    calendarOverview: vi.fn(async () => ({ calendars: [], accounts: [] })),
    listCalendarEvents: vi.fn(async () => []),
    calendarBirthdays: vi.fn(async () => ({ people: [], asks: [] })),
    checkGoogleCalendars: vi.fn(async () => {}),
    checkIcloudCalendars: vi.fn(async () => {}),
    decideAssistantChanges: (ids: number[], yes: boolean) => decide(ids, yes),
    askAboutFocusLine: async (...args: unknown[]) => {
      ask(...args);
      const entry = {
        id: 1,
        batch: 1,
        origin: { from: "focus", conversation: null, message: null },
        said: args[0],
        small: false,
        state: "proposed",
        change: { kind: "add_memory", value, project: null, condition: null, ends_on },
        about: value,
        project: null,
        fields: [{ name: "ends_on", from: null, to: ends_on }],
        becomes: { value, ends_on },
        reason: "",
        by_model: false,
        based_on: [],
        since: [],
        at: "2027-01-01T10:00:00.000Z",
        undone_at: null,
        carrier: null,
      };
      return { result: "proposed", proposed: { entries: [entry], dropped: 0, offer: false } };
    },
    routeFocusInput: vi.fn(async () => ({
      kind: "prefer",
      draft: {
        scope: "global",
        entity_id: null,
        project_name: null,
        condition: null,
        value,
        ends_on,
      },
    })),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
});
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({ briefing: null, busy: false, refresh: vi.fn(async () => {}) }),
}));
// The box is in the briefing's window.
vi.mock("./Briefing", () => ({
  Briefing: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("./FocusUpcoming", () => ({ FocusUpcoming: () => null }));

import { FocusView } from "./FocusView";
import { ThemeProvider } from "../theme";

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

describe("a preference typed into the focus box", () => {
  it("shows the day it ends before keeping it", async () => {
    render(
      <ThemeProvider>
        <FocusView onOpenProject={() => {}} onAsk={() => {}} zone="Etc/UTC" />
      </ThemeProvider>,
    );
    await act(async () => {});
    fireEvent.change(screen.getByPlaceholderText(/^Ask a question/), {
      target: { value: "until the 2nd I am in Paris" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Go" }));
    });

    expect(ask.mock.calls[0].slice(0, 1)).toEqual(["until the 2nd I am in Paris"]);
    const prompt = screen.getByRole("group", { name: "Save in PM? I am in Paris" });
    expect(prompt.textContent).toMatch(/Remember I am in Paris.*Until: 02-01-2099/);
    expect(decide).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    });
    expect(decide).toHaveBeenCalledWith([1], true);
    expect(screen.getByRole("group", { name: /^Saved in PM/ })).toBeTruthy();
  });
});
