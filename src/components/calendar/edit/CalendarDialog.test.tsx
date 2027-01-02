// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The window for a calendar itself: Google's yes first, only what changed is saved, and nobody is let in
// or shut out before a yes to a sentence that names them.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Managed } from "../../../lib/calendarEdit/manage";
import type { Calendar, CalendarAccount, CalendarShared } from "../../../lib/types";

const writes = vi.hoisted(() => ({
  changeCalendar: vi.fn(),
  letSee: vi.fn(),
  makeCalendar: vi.fn(),
  stopSeeing: vi.fn(),
  whoSees: vi.fn(),
}));
const allow = vi.hoisted(() => vi.fn());
const theme = vi.hoisted(() => ({ colorblind: false }));
vi.mock("./useEventWrites", () => writes);
vi.mock("../../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  allowManagingCalendars: allow,
}));
vi.mock("../../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard", ...theme }),
}));

import { CalendarDialog } from "./CalendarDialog";

const account = {
  id: "gcal:me@example.com",
  provider: "google",
  email: "me@example.com",
  label: "me",
} as CalendarAccount;
const calendar = {
  id: "gcal:me@example.com:choir",
  source_id: "gcal:me@example.com",
  name: "Choir",
  color: "#9FE1E7",
} as Calendar;
const line = (who: string, role: string, over: Partial<CalendarShared> = {}): CalendarShared => ({
  id: `user:${who}`,
  whom: "person",
  who,
  role,
  fixed: false,
  ...over,
});
const LINES = [line("me@example.com", "owner", { fixed: true }), line("sam@example.org", "reader")];

async function open(what: Managed, allowed = true) {
  const on = { onAllowed: vi.fn(), onClose: vi.fn() };
  render(<CalendarDialog what={what} allowed={allowed} {...on} />);
  await act(async () => {});
  return on;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const press = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  writes.whoSees.mockResolvedValue(LINES);
  writes.makeCalendar.mockResolvedValue("new");
  writes.changeCalendar.mockResolvedValue(undefined);
  allow.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("CalendarDialog", () => {
  it("asks for Google's permission first, and goes on once it is there", async () => {
    const on = await open({ account, calendar }, false);
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(writes.whoSees).not.toHaveBeenCalled();
    await press("Ask Google…");
    expect(allow).toHaveBeenCalledWith("me@example.com");
    expect(on.onAllowed).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Name")).toBeTruthy();
  });

  it("says why when Google's yes isn't whole, and stays where it was", async () => {
    allow.mockRejectedValue("Nothing changed.");
    const on = await open({ account }, false);
    await press("Ask Google…");
    expect(screen.getByText("Nothing changed.")).toBeTruthy();
    expect(button("Ask Google…")).toBeTruthy();
    expect(on.onAllowed).not.toHaveBeenCalled();
  });

  it("makes a calendar with a name and, if one was picked, a colour", async () => {
    const on = await open({ account });
    expect(button("Create calendar").disabled).toBe(true);
    type("Name", "  Book club ");
    fireEvent.click(screen.getByLabelText("Basil"));
    await press("Create calendar");
    expect(writes.makeCalendar).toHaveBeenCalledWith(account.id, "Book club", "#0b8043");
    expect(on.onClose).toHaveBeenCalledOnce();
    expect(writes.whoSees).not.toHaveBeenCalled();
  });

  it("keeps what was typed when it can't be made", async () => {
    writes.makeCalendar.mockRejectedValue("Google is busy.");
    const on = await open({ account });
    type("Name", "Book club");
    await press("Create calendar");
    expect(screen.getByText("Google is busy.")).toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Book club");
    expect(on.onClose).not.toHaveBeenCalled();
  });

  it("saves only what changed", async () => {
    await open({ account, calendar });
    expect(button("Save").disabled).toBe(true);
    expect((screen.getByLabelText("Its colour now") as HTMLInputElement).checked).toBe(true);
    type("Name", "Band");
    await press("Save");
    expect(writes.changeCalendar).toHaveBeenCalledWith(calendar.id, "Band", null);
  });

  it("is only about the colour for a calendar that isn't the account's own, and for the other services", async () => {
    const only = "colour" as const;
    await open({ account, calendar, only });
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(writes.whoSees).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Basil"));
    await press("Save");
    expect(writes.changeCalendar).toHaveBeenCalledWith(calendar.id, null, "#0b8043");
    cleanup();

    // Outlook needs no further permission, and is told one of its own names.
    const outlook = { ...account, id: "outlook:me@example.com", provider: "microsoft" };
    const theirs = { ...calendar, source_id: outlook.id, color: "#87d28e" };
    await open({ account: outlook, calendar: theirs, only }, false);
    expect(screen.getAllByRole("radio").length).toBe(9);
    expect((screen.getByLabelText("Green") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/It changes in Outlook too, which has only these nine/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Teal"));
    await press("Save");
    expect(writes.changeCalendar).toHaveBeenLastCalledWith(calendar.id, null, "lightTeal");
  });

  it("says that a subscription's colour is PM's, and when PM shows none of them", async () => {
    const link = { ...account, id: "ics:1", provider: "other", email: null };
    theme.colorblind = true;
    await open({
      account: link,
      calendar: { ...calendar, source_id: "ics:1", color: null },
      only: "colour",
    });
    theme.colorblind = false;
    expect(screen.getByText(/PM keeps this colour itself/)).toBeTruthy();
    expect((screen.getByLabelText("PM picks one") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText(/Google/)).toBeNull();
    expect(screen.getByText(/while the colour-blind palette is on/)).toBeTruthy();
  });

  it("shares only after a yes to who sees what", async () => {
    writes.letSee.mockResolvedValue([...LINES, line("mia@example.org", "writer")]);
    await open({ account, calendar });
    type("Share with this email address", "mia@example.org");
    type("What they may do", "change");
    await press("Share…");
    expect(writes.letSee).not.toHaveBeenCalled();
    expect(
      screen.getByText(/^mia@example\.org will see every event in Choir, past ones and private/),
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(button("Share")));
    await press("Share");
    expect(writes.letSee).toHaveBeenCalledWith(calendar.id, "mia@example.org", "change", null);
    expect(screen.getByLabelText("What mia@example.org may do")).toBeTruthy();
  });

  it("asks before somebody sees more or nothing, and a no changes nothing", async () => {
    writes.stopSeeing.mockResolvedValue([LINES[0]]);
    await open({ account, calendar });
    type("What sam@example.org may do", "change");
    expect(screen.getByText(/^sam@example\.org will see every event in Choir/)).toBeTruthy();
    await press("Cancel");
    expect(writes.letSee).not.toHaveBeenCalled();
    expect((screen.getByLabelText("What sam@example.org may do") as HTMLSelectElement).value).toBe(
      "see",
    );
    await press("Stop sharing with sam@example.org");
    expect(screen.getByText(/^sam@example\.org will no longer see Choir/)).toBeTruthy();
    await press("Stop sharing");
    expect(writes.stopSeeing).toHaveBeenCalledWith(calendar.id, LINES[1]);
    expect(screen.queryByLabelText("What sam@example.org may do")).toBeNull();
  });

  it("only shows an owner, and a company or everyone without a choice", async () => {
    writes.whoSees.mockResolvedValue([
      LINES[0],
      line("", "reader", { id: "default", whom: "everyone" }),
      line("example.org", "freeBusyReader", { id: "domain:example.org", whom: "domain" }),
    ]);
    await open({ account, calendar });
    expect(screen.getByText("Owner")).toBeTruthy();
    expect(screen.getByText("Everyone on the internet")).toBeTruthy();
    expect(screen.getByText("Everyone at example.org")).toBeTruthy();
    expect(screen.queryByLabelText(/^What .* may do$/)).toBe(
      screen.getByLabelText("What they may do"),
    );
    expect(screen.queryByLabelText("Stop sharing with me@example.com")).toBeNull();
    expect(button("Stop sharing with Everyone on the internet")).toBeTruthy();
  });

  it("reads the list again after a change that failed", async () => {
    writes.letSee.mockRejectedValue("Changed somewhere else.");
    await open({ account, calendar });
    type("What sam@example.org may do", "busy");
    await press("Change it");
    expect(screen.getByText("Changed somewhere else.")).toBeTruthy();
    expect(writes.whoSees).toHaveBeenCalledTimes(2);
  });

  it("offers to try again when Google didn't say who sees it", async () => {
    writes.whoSees.mockRejectedValueOnce("No connection.");
    await open({ account, calendar });
    expect(screen.queryByLabelText("Share with this email address")).toBeNull();
    await press("Try again");
    expect(screen.getByLabelText("Share with this email address")).toBeTruthy();
  });
});
