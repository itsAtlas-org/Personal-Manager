// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The focus box's confirm strip for a preference that ends on a day: the day is shown before Save,
// and saved as it came.

import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const addPreference = vi.fn();

vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    listProjectOverviews: vi.fn(async () => []),
    calendarOverview: vi.fn(async () => ({ calendars: [], accounts: [] })),
    listCalendarEvents: vi.fn(async () => []),
    calendarBirthdays: vi.fn(async () => ({ people: [], asks: [] })),
    checkGoogleCalendars: vi.fn(async () => {}),
    checkIcloudCalendars: vi.fn(async () => {}),
    addPreference: (...args: unknown[]) => addPreference(...args),
    routeFocusInput: vi.fn(async () => ({
      kind: "prefer",
      draft: {
        scope: "global",
        entity_id: null,
        project_name: null,
        condition: null,
        value: "I am in Paris",
        ends_on: "2099-01-02",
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
  it("shows the day it ends before saving it", async () => {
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

    expect(screen.getByText(/Remember:/).textContent).toContain("· until 02-01-2099");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(addPreference).toHaveBeenCalledWith("global", null, null, "I am in Paris", "2099-01-02");
  });
});
