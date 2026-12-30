// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A public-link subscription that shows what a linked iCloud calendar already shows is pointed out,
// with an offer to remove it that asks first. PM never removes one itself. Every command is a stub.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  addIcsFeed: vi.fn(),
  listIcsFeeds: vi.fn(),
  listDuplicateFeeds: vi.fn(),
  calendarOverview: vi.fn(),
  removeIcsFeed: vi.fn(),
  onCalendarSynced: vi.fn(),
}));
vi.mock("../lib/ipc", () => ({
  ...ipc,
  setCalendarKind: vi.fn(),
  syncCalendar: vi.fn(),
  getPref: vi.fn(async () => null),
  setPref: vi.fn(async () => {}),
}));

import { ThemeProvider } from "../theme";
import { IcsFeedSubscription } from "./IcsFeedSubscription";
import { ConnectorSummaryContext, type ConnectorSummary } from "./connectorSummary";
import { formatWhen } from "../lib/format";

const WARNING = /shows the same events as/;
let synced: () => void = () => {};

async function show() {
  render(
    <ThemeProvider>
      <IcsFeedSubscription provider="apple" />
    </ThemeProvider>,
  );
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  ipc.listIcsFeeds.mockResolvedValue([
    { id: "ics:aa", label: "Family", provider: "apple" },
    { id: "ics:bb", label: "Club", provider: "apple" },
  ]);
  ipc.calendarOverview.mockResolvedValue({ accounts: [], calendars: [], last_sync: null });
  ipc.listDuplicateFeeds.mockResolvedValue([
    { feed_id: "ics:aa", calendar_name: "Home", apple_id: "ramit@example.org" },
  ]);
  ipc.onCalendarSynced.mockImplementation(async (then: () => void) => {
    synced = then;
    return () => {};
  });
  ipc.removeIcsFeed.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("a subscription to a linked iCloud calendar", () => {
  it("is pointed out on its own row, and removed only after a question", async () => {
    await show();
    const rows = screen.getAllByRole("listitem");
    expect(rows[0].textContent).toContain("Home");
    expect(rows[0].textContent).toContain("ramit@example.org");
    // PM shows a shared event once, so it says what is true: the link isn't needed.
    expect(rows[0].textContent).toContain(
      "so you don’t need both. PM checks the iCloud one more often.",
    );
    expect(rows[1].textContent).not.toMatch(WARNING);
    fireEvent.click(within(rows[0]).getByRole("button", { name: "Remove this subscription" }));
    expect(ipc.removeIcsFeed).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    await act(async () => {});
    expect(ipc.removeIcsFeed).toHaveBeenCalledWith("ics:aa");
  });

  it("is looked for as soon as a link is added", async () => {
    ipc.listDuplicateFeeds.mockResolvedValueOnce([]);
    ipc.addIcsFeed.mockResolvedValue(undefined);
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Add another calendar link" }));
    fireEvent.change(screen.getByPlaceholderText(/iCal\/ICS URL/), {
      target: { value: "https://p42-caldav.icloud.com/published/2/made-up" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add feed" }));
    await act(async () => {});
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it("is looked for again when calendars sync", async () => {
    ipc.listDuplicateFeeds.mockResolvedValueOnce([]);
    await show();
    expect(screen.queryByText(WARNING)).toBeNull();
    await act(async () => synced());
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it("says nothing when the look fails", async () => {
    ipc.listDuplicateFeeds.mockRejectedValue("no");
    await show();
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(screen.queryByText("no")).toBeNull();
  });
});

it("says when its own links last synced, not when another source did", async () => {
  const own = "2026-11-01T08:00:00Z";
  ipc.calendarOverview.mockResolvedValue({
    accounts: [{ id: "ics:aa", state: "ok", last_synced_at: own }],
    calendars: [],
    last_sync: "2026-11-20T08:00:00Z",
  });
  const report = vi.fn<(key: string, summary: ConnectorSummary) => void>();
  render(
    <ThemeProvider>
      <ConnectorSummaryContext.Provider value={report}>
        <IcsFeedSubscription provider="apple" />
      </ConnectorSummaryContext.Provider>
    </ThemeProvider>,
  );
  await act(async () => {});
  expect(report.mock.calls[report.mock.calls.length - 1]![1].lastSync).toBe(own);
  expect(screen.getByText(`Last synced ${formatWhen(own)}`)).toBeTruthy();
});
