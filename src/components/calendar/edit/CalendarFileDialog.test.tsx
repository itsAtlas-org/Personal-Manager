// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing a calendar file in: what is said before anything is added, one run and how it ended, and a
// run that was stopped going on.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateTargets } from "../../../lib/calendarEdit/createTargets";
import type { CalendarFile, FileBroughtIn } from "../../../lib/types";

const writes = vi.hoisted(() => ({
  bringIn: vi.fn(),
  chooseFile: vi.fn(),
  countThere: vi.fn(),
  letFileGo: vi.fn(),
  stopBringingIn: vi.fn(),
}));
vi.mock("./useEventWrites", () => writes);
vi.mock("../../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { CalendarFileDialog } from "./CalendarFileDialog";

const file = (over: Partial<CalendarFile> = {}): CalendarFile => ({
  token: "t1",
  name: "choir.ics",
  events: [
    { title: "Choir", start: "2027-03-01T18:00:00", all_day: false, repeats: null, changed: 2 },
    { title: "", start: "2027-03-05", all_day: true, repeats: null, changed: 0 },
  ],
  total: 2,
  left_out: [],
  left_out_total: 0,
  with_guests: 0,
  unknown_zones: 0,
  cut_short: false,
  ...over,
});

const came = (over: Partial<FileBroughtIn> = {}): FileBroughtIn => ({
  added: 2,
  there: 0,
  not_added: [],
  not_added_total: 0,
  waiting: 0,
  problem: null,
  ...over,
});

const targets = {
  groups: [
    {
      account: { id: "a1", email: "me@example.com", label: "me" },
      targets: [
        { calendar: { id: "c1", name: "Home" }, account: { id: "a1", email: "me@example.com" } },
        { calendar: { id: "c2", name: "Music" }, account: { id: "a1", email: "me@example.com" } },
      ],
    },
  ],
  off: [],
} as unknown as CreateTargets;

function open(first: Parameters<typeof CalendarFileDialog>[0]["first"] = { file: file() }) {
  const on = { onBroughtIn: vi.fn(), onClose: vi.fn() };
  render(
    <CalendarFileDialog
      first={first}
      targets={targets}
      calendarId="c1"
      hidden={new Set()}
      colorOf={() => "#123456"}
      shapeOf={() => undefined}
      {...on}
    />,
  );
  return on;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  writes.countThere.mockResolvedValue(0);
  writes.letFileGo.mockResolvedValue(undefined);
  writes.stopBringingIn.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("CalendarFileDialog", () => {
  it("shows what is in the file, and what won't come along, before anything is added", async () => {
    writes.countThere.mockResolvedValue(1);
    open({
      file: file({
        with_guests: 1,
        unknown_zones: 1,
        cut_short: true,
        left_out: [{ title: "Old", why: "cancelled" }],
        left_out_total: 3,
      }),
    });
    expect(screen.getByText("2 events in this file:")).toBeTruthy();
    expect(screen.getByText("Choir")).toBeTruthy();
    expect(screen.getByText(/2 dates changed/)).toBeTruthy();
    expect(screen.getByText("(no title)")).toBeTruthy();
    expect(screen.getByText(/1 event has guests/)).toBeTruthy();
    expect(screen.getByText(/time zone PM doesn't know/)).toBeTruthy();
    expect(screen.getByText(/stops in the middle/)).toBeTruthy();
    expect(screen.getByText(/called off/)).toBeTruthy();
    expect(screen.getByText("and 2 more")).toBeTruthy();
    expect(await screen.findByText(/1 is in it already/)).toBeTruthy();
    // What it says it adds is what it will.
    expect(button("Add 1 event")).toBeTruthy();
    expect(writes.bringIn).not.toHaveBeenCalled();
  });

  it("has nothing to add where all of them are already", async () => {
    writes.countThere.mockResolvedValue(2);
    open();
    expect(await screen.findByText(/All of them are in it/)).toBeTruthy();
    expect((button("Add") as HTMLButtonElement).disabled).toBe(true);
  });

  it("brings it into the calendar picked, and says what came of it", async () => {
    let finish: (r: FileBroughtIn) => void = () => {};
    writes.bringIn.mockImplementation((_t, _c, tell: (n: number) => void) => {
      tell(1);
      return new Promise((r) => (finish = r));
    });
    const on = open();
    fireEvent.click(button("Add 2 events"));
    expect(writes.bringIn).toHaveBeenCalledWith("t1", "c1", expect.any(Function));
    expect(await screen.findByText("1 of 2")).toBeTruthy();
    // It can't be closed while it runs: how it ends is always seen.
    expect((button("Close") as HTMLButtonElement).disabled).toBe(true);
    await act(async () =>
      finish(came({ added: 1, not_added: [{ title: "Choir", why: "No." }], not_added_total: 1 })),
    );
    expect(screen.getByText("1 event added.")).toBeTruthy();
    expect(screen.getByText(/1 wasn't added/)).toBeTruthy();
    expect(on.onBroughtIn).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]!);
    expect(writes.letFileGo).toHaveBeenCalledWith("t1");
    expect(on.onClose).toHaveBeenCalledTimes(1);
  });

  it("is stopped, and goes on in the same calendar", async () => {
    let finish: (r: FileBroughtIn) => void = () => {};
    writes.bringIn.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const on = open();
    fireEvent.click(button("Add 2 events"));
    fireEvent.click(button("Stop"));
    expect(writes.stopBringingIn).toHaveBeenCalledWith("t1");
    await act(async () => finish(came({ added: 1, waiting: 1 })));
    expect(screen.getByText(/1 is still to do/)).toBeTruthy();
    expect((button(/^Calendar: Home/) as HTMLButtonElement).disabled).toBe(true);
    writes.bringIn.mockResolvedValueOnce(came());
    fireEvent.click(button("Go on"));
    await waitFor(() => expect(screen.getByText("2 events added.")).toBeTruthy());
    expect(on.onBroughtIn).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Go on" })).toBeNull();
  });

  it("says why a file can't be read, and takes another", async () => {
    open({ error: "That isn't a calendar file PM can read." });
    expect(screen.getByText("That isn't a calendar file PM can read.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
    // Called off: nothing changes.
    writes.chooseFile.mockResolvedValueOnce(null);
    await act(async () => void fireEvent.click(button("Choose another file")));
    expect(screen.getByText("That isn't a calendar file PM can read.")).toBeTruthy();
    writes.chooseFile.mockResolvedValueOnce({ file: file() });
    await act(async () => void fireEvent.click(button("Choose another file")));
    expect(button("Add 2 events")).toBeTruthy();
  });

  it("says what stopped it before it began, and can be tried again", async () => {
    writes.bringIn.mockRejectedValueOnce(new Error("PM is still bringing that file in."));
    const on = open();
    await act(async () => void fireEvent.click(button("Add 2 events")));
    expect(screen.getByText("PM is still bringing that file in.")).toBeTruthy();
    expect(button("Add 2 events")).toBeTruthy();
    expect(on.onBroughtIn).not.toHaveBeenCalled();
  });
});
