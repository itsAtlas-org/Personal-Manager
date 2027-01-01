// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What App gives the command palette to do things with: Ctrl+K, the words, Enter, and the same form
// or page as the thing's button opens. Over App itself, as it is App that does the wiring.

import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calendar = vi.hoisted(() => ({ read: vi.fn(async (): Promise<unknown> => null) }));
const writable = {
  accounts: [{ id: "g", provider: "google", email: "me@example.org" }],
  editing: { g: "on" },
  ask_access: {},
  default_length: {},
  auto_meet: {},
  history_ready: true,
  mirror_start: "2020-01-01T00:00:00Z",
  mirror_end: "2040-01-01T00:00:00Z",
  calendars: [
    {
      id: "c",
      source_id: "g",
      provider: "google",
      selected: true,
      access_role: "owner",
      is_primary: true,
      name: "Me",
      conference_types: [],
    },
  ],
};
vi.mock("./lib/ipc", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const stub = Object.fromEntries(
    Object.keys(real).map((k) => [
      k,
      k.startsWith("on")
        ? () => Promise.resolve(() => {})
        : () => Promise.resolve(/^(list|get.*s$)/.test(k) ? [] : null),
    ]),
  );
  return {
    ...stub,
    moodDays: async () => [],
    aiProviderStatus: async () => ({
      onboarding_done: true,
      has_cloud_key: true,
      local_configured: false,
    }),
    getSettings: async () => null,
    dueEventReminders: async () => [],
    whatAddsUp: async () => [],
    calendarOverview: () => calendar.read(),
  };
});

import App from "./App";
import { CapabilityProvider } from "./lib/capabilities";
import { ThemeProvider, UserTimeProvider } from "./theme";

beforeEach(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  render(
    <ThemeProvider>
      <UserTimeProvider surface="main">
        <CapabilityProvider>
          <App />
        </CapabilityProvider>
      </UserTimeProvider>
    </ThemeProvider>,
  );
  await screen.findByPlaceholderText(/^Ask/);
});
afterEach(() => {
  // A row picked in one test leaves no Enter ignored in the next.
  fireEvent.keyDown(window, { key: "Shift" });
  cleanup();
  vi.unstubAllGlobals();
});

async function ask(typed: string) {
  await act(async () => fireEvent.keyDown(window, { key: "k", ctrlKey: true }));
  const box = screen.getByRole("combobox", { name: /^Search projects/ });
  fireEvent.change(box, { target: { value: typed } });
  let picked = 0;
  await act(async () => {
    fireEvent.keyDown(box, { key: "Enter" });
    picked = performance.now();
  });
  // When the row was picked: what it opens can take a while to draw here.
  return picked;
}

describe("Ctrl+K does things", () => {
  it("opens the task editor on a task planned for today, with the title typed", async () => {
    await ask("add task Buy milk");
    expect(screen.getByDisplayValue("Buy milk")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add task" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  });

  it("opens Add a person on the People tab, with the name typed", async () => {
    await ask("add person Ada Example");
    expect(await screen.findByRole("dialog", { name: "Add a person" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByDisplayValue("Ada Example"));
  });

  it("starts a chat on the Chats tab", async () => {
    await ask("new chat");
    expect(document.querySelector('[data-help="chat-composer"]')).toBeTruthy();
  });

  it("shows What's New", async () => {
    await ask("what's new");
    expect(screen.getByRole("dialog", { name: "What's New" })).toBeTruthy();
  });

  it.each(["add task Buy milk", "add person Ada Example", "back up", "what's new", "focus"])(
    "ignores the second press of the Enter that asked for “%s”",
    async (typed) => {
      const picked = await ask(typed);
      expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
      // Not cancelled, an Enter presses the button that has focus.
      const again = createEvent.keyDown(document.activeElement!, { key: "Enter" });
      Object.defineProperty(again, "timeStamp", { value: picked });
      const left = await act(async () => fireEvent(document.activeElement!, again));
      expect(left).toBe(false);
    },
  );

  it("opens Settings at Backup for a backup, and starts none", async () => {
    await ask("back up");
    const row = await screen.findByRole("button", { name: "Backup" });
    expect(row.getAttribute("aria-current")).toBe("page");
  });

  it("drops an event not yet opened when the Calendar is left", async () => {
    // The palette's own read says an event can be added; the Calendar's is still on its way.
    calendar.read.mockResolvedValue(writable);
    await act(async () => fireEvent.keyDown(window, { key: "k", ctrlKey: true }));
    const box = screen.getByRole("combobox", { name: /^Search projects/ });
    fireEvent.change(box, { target: { value: "add event Dentist" } });
    await screen.findByRole("option", { name: /Add an event/ });
    // From here every read hangs, until the Calendar has been left.
    calendar.read.mockReturnValue(new Promise(() => {}));
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    await ask("focus");
    calendar.read.mockResolvedValue(writable);
    await ask("calendar");
    await screen.findByRole("group", { name: "Calendar view" });
    await act(async () => {});
    await act(async () => {});
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
  });
});
