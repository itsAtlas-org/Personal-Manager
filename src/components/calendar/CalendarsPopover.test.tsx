// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The pop-out's "Calendars 2/3" button: the same list the sidebar shows, in a popover that stays open
// while you tick and closes on Esc with focus back on the button.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Calendar, CalendarAccount, CalendarOverlay } from "../../lib/types";

vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { CalendarsPopover } from "./CalendarsPopover";

afterEach(cleanup);

// jsdom ships no ResizeObserver; the popover builds one to keep its panel placed.
beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

const ACCOUNTS = [
  { id: "gcal:me@x.com", provider: "google", email: "me@x.com", label: "Me" },
] as CalendarAccount[];
const cal = (id: string, name: string, selected = true) =>
  ({ id, name, selected, source_id: "gcal:me@x.com" }) as Calendar;
const CALENDARS = [cal("work", "Work"), cal("home", "Home"), cal("off", "Not synced", false)];

const mod = (source: string, label: string): CalendarOverlay => ({
  source,
  label,
  tab: null,
  entries: [],
});
const PINBOARD = mod("pm:pinboard", "Pinboard");

function mount(
  hidden: string[] = ["home"],
  onToggle = vi.fn(),
  overlays: CalendarOverlay[] = [PINBOARD],
) {
  render(
    <CalendarsPopover
      accounts={ACCOUNTS}
      calendars={CALENDARS}
      overlays={overlays}
      hidden={new Set(hidden)}
      onToggle={onToggle}
      colorOf={() => "var(--ink4)"}
    />,
  );
  return { onToggle, trigger: screen.getByRole("button", { name: "Calendars 1/2" }) };
}

describe("CalendarsPopover", () => {
  it("reads how many calendars show out of how many sync, closed until pressed", () => {
    const { trigger } = mount();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    // No aria-haspopup: "true" announces a menu, and the panel is a group of checkboxes.
    expect(trigger.hasAttribute("aria-haspopup")).toBe(false);
    expect(screen.queryByRole("group", { name: "Calendars to show" })).toBeNull();
  });

  it("lists the Personal Manager rows and the account's calendars, leaving out one that isn't synced", () => {
    const { trigger } = mount();
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const list = within(screen.getByRole("group", { name: "Calendars to show" }));
    for (const name of ["Milestones", "Tasks", "Pinboard", "Work", "Home"]) {
      expect(list.getByRole("checkbox", { name })).toBeTruthy();
    }
    expect(list.getByText("me@x.com")).toBeTruthy();
    expect(list.queryByRole("checkbox", { name: "Not synced" })).toBeNull();
    // Ticked = shown.
    expect((list.getByRole("checkbox", { name: "Work" }) as HTMLInputElement).checked).toBe(true);
    expect((list.getByRole("checkbox", { name: "Home" }) as HTMLInputElement).checked).toBe(false);
  });

  // A mod picks its row's name, so it sits under a heading of its own and never among PM's rows.
  it("gives each mod a row under Mods, ticked unless hidden, and toggles it by its source", () => {
    const { trigger, onToggle } = mount(["home", "mod:acme.bins"], vi.fn(), [
      PINBOARD,
      mod("mod:acme.habits", "Tasks"),
      mod("mod:acme.bins", "Bin days"),
    ]);
    fireEvent.click(trigger);
    const mods = within(screen.getByText("Mods").parentElement!);
    expect(mods.getAllByRole("checkbox")).toHaveLength(2);
    const habits = mods.getByRole("checkbox", { name: "Tasks" }) as HTMLInputElement;
    expect(habits.checked).toBe(true);
    const bins = mods.getByRole("checkbox", { name: "Bin days" }) as HTMLInputElement;
    expect(bins.checked).toBe(false);
    fireEvent.click(habits);
    expect(onToggle).toHaveBeenCalledWith(["mod:acme.habits"], false);
    const own = within(screen.getByText("Personal Manager").parentElement!);
    expect(own.getAllByRole("checkbox")).toHaveLength(4);
  });

  it("has no Pinboard row and no Mods heading with no such mod installed", () => {
    const { trigger } = mount(["home"], vi.fn(), []);
    fireEvent.click(trigger);
    expect(screen.getByRole("checkbox", { name: "Milestones" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Pinboard" })).toBeNull();
    expect(screen.queryByText("Mods")).toBeNull();
  });

  it("says whose each group is when two accounts share an address", () => {
    render(
      <CalendarsPopover
        accounts={[
          ...ACCOUNTS,
          { id: "icloudcal:me@x.com", provider: "icloud", email: "me@x.com" } as CalendarAccount,
        ]}
        calendars={[
          { ...cal("work", "Work"), provider: "google" },
          { ...cal("fam", "Family"), provider: "icloud", source_id: "icloudcal:me@x.com" },
        ]}
        overlays={[]}
        hidden={new Set()}
        onToggle={vi.fn()}
        colorOf={() => "var(--ink4)"}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Calendars 2/2" }));
    expect(screen.getByText("me@x.com · Google")).toBeTruthy();
    expect(screen.getByText("me@x.com · iCloud")).toBeTruthy();
  });

  it("ticking calls onToggle with the id, and the list stays open for the next", () => {
    const { trigger, onToggle } = mount();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("checkbox", { name: "Work" }));
    expect(onToggle).toHaveBeenCalledWith(["work"], false);
    fireEvent.click(screen.getByRole("checkbox", { name: "Home" }));
    expect(onToggle).toHaveBeenLastCalledWith(["home"], true);
    expect(screen.getByRole("group", { name: "Calendars to show" })).toBeTruthy();
  });

  it("Esc closes it and puts focus back on the button", () => {
    const { trigger } = mount();
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Calendars to show" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("opens the window for a calendar of your own, on an account PM edits, and closes for it", () => {
    const onManage = vi.fn();
    const own = (id: string, name: string, access_role: string) => ({
      ...cal(id, name),
      access_role,
    });
    const list = (status: "on" | "off") => (
      <CalendarsPopover
        accounts={ACCOUNTS}
        calendars={[own("work", "Work", "owner"), own("team", "Team", "writer")]}
        overlays={[]}
        hidden={new Set()}
        onToggle={vi.fn()}
        colorOf={() => "var(--ink4)"}
        editing={{ "gcal:me@x.com": status }}
        onManage={onManage}
      />
    );
    const { rerender } = render(list("off"));
    fireEvent.click(screen.getByRole("button", { name: "Calendars 2/2" }));
    // An account that said no to editing shows nothing new.
    expect(screen.queryByRole("button", { name: /^New calendar|^Name, colour/ })).toBeNull();
    rerender(list("on"));
    expect(screen.queryByRole("button", { name: "Name, colour and sharing of Team" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Name, colour and sharing of Work" }));
    expect(onManage.mock.calls[0][0].calendar.id).toBe("work");
    expect(screen.queryByText("Team")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Calendars 2/2" }));
    fireEvent.click(screen.getByRole("button", { name: "New calendar in me@x.com" }));
    expect(onManage).toHaveBeenLastCalledWith({ account: ACCOUNTS[0] });
  });
});
