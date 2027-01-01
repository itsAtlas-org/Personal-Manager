// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  getPerson: vi.fn(),
  updatePerson: vi.fn(),
  putPersonOnEvent: vi.fn(),
  notTheirBirthday: vi.fn(),
}));
vi.mock("../../../lib/ipc", async (real) => ({ ...(await real<object>()), ...ipc }));

import type { Whose } from "../../../lib/birthdays";
import type { CalendarEvent } from "../../../lib/types";
import { BirthdayOnEvent } from "./BirthdayOnEvent";

const event = {
  id: "cal:b1",
  calendar_id: "cal",
  summary: "Sam's birthday",
  start: "2026-05-12",
  all_day: true,
  uid: "u1",
  event_type: "birthday",
} as CalendarEvent;
const whose = (more: Partial<Whose> = {}, birthday: string | null = "1990-05-12"): Whose => ({
  person: {
    id: 7,
    uid: "p7",
    name: "Sam Okafor",
    birthday,
    leap_day: null,
    is_me: false,
    events: [],
  },
  fromContact: true,
  asking: false,
  ...more,
});
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => {
  ipc.getPerson.mockResolvedValue({
    id: 7,
    uid: "p7",
    display_name: "Sam Okafor",
    given_name: "Sam",
    family_name: "Okafor",
    birthday: "1990-05-12",
    leap_day: null,
    met_where: "",
    notes: "Likes tea",
    details: [],
    labels: [],
    updated_at: "v1",
  });
  ipc.updatePerson.mockResolvedValue({});
  ipc.putPersonOnEvent.mockResolvedValue({});
  ipc.notTheirBirthday.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BirthdayOnEvent", () => {
  it("opens the person, and changes nothing where the address book can't be changed", async () => {
    const open = vi.fn();
    render(<BirthdayOnEvent event={event} whose={whose()} onOpenPerson={open} />);
    await press("Open Sam Okafor");
    expect(open).toHaveBeenCalledWith("p7");
    expect(screen.queryByRole("button", { name: "Change birthday…" })).toBeNull();
  });

  it("saves a changed date on the person as they are now", async () => {
    render(<BirthdayOnEvent event={event} whose={whose()} canChange />);
    await press("Change birthday…");
    const day = screen.getByRole("textbox", { name: "Birthday day" });
    fireEvent.change(day, { target: { value: "40" } });
    await press("Save");
    expect(screen.getByRole("alert").textContent).toBe("That isn't a real date.");
    expect(ipc.updatePerson).not.toHaveBeenCalled();
    fireEvent.change(day, { target: { value: "14" } });
    await press("Save");
    expect(ipc.updatePerson).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ birthday: "1990-05-14", notes: "Likes tea" }),
      "v1",
    );
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("asks for the other day of a 29 February first", async () => {
    render(<BirthdayOnEvent event={event} whose={whose()} canChange />);
    await press("Change birthday…");
    for (const [part, value] of [
      ["day", "29"],
      ["month", "02"],
      ["year", ""],
    ])
      fireEvent.change(screen.getByRole("textbox", { name: `Birthday ${part}` }), {
        target: { value },
      });
    await press("Save");
    expect(ipc.updatePerson).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "1 March" }));
    await press("Save");
    expect(ipc.updatePerson.mock.calls[0][1]).toMatchObject({
      birthday: "--02-29",
      leap_day: "mar1",
    });
  });

  it("offers the day of one put on the calendar by hand, and keeps the year", async () => {
    const own = whose({ fromContact: false }, "1990-05-10");
    const { rerender } = render(<BirthdayOnEvent event={event} whose={own} canChange />);
    await press("Put this date on Sam Okafor");
    expect(ipc.updatePerson.mock.calls[0][1]).toMatchObject({ birthday: "1990-05-12" });
    rerender(<BirthdayOnEvent event={event} whose={whose({ fromContact: false })} canChange />);
    expect(screen.queryByRole("button", { name: "Put this date on Sam Okafor" })).toBeNull();
  });

  it("asks whose it is, and keeps either answer", async () => {
    render(<BirthdayOnEvent event={event} whose={whose({ asking: true })} canChange />);
    screen.getByText("Is this Sam Okafor's birthday?");
    await press("Yes");
    expect(ipc.putPersonOnEvent).toHaveBeenCalledWith("cal:b1", 7, true, "every");
    ipc.notTheirBirthday.mockRejectedValueOnce("Not now.");
    await press("No");
    expect(ipc.notTheirBirthday).toHaveBeenCalledWith("cal:b1", 7);
    expect(screen.getByRole("status").textContent).toBe("Not now.");
  });
});
