// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The travel check's Step 0 probe in the Developer tab: the counts under plain labels, the flights
// found as rule, cities and times (each in its own zone, DD-MM-YYYY and the locale's clock), and no
// id or title anywhere, since the backend sends none.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatClock, formatDateTime } from "../../lib/format";
import type { DevFlightProbe, DevFlightProbeCounts } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  devFlightProbe: vi.fn(),
  locationZone: vi.fn(async () => ({ reads: [], status: "not_opted_in", checked_at: null })),
}));
vi.mock("../../lib/ipc", () => ipc);
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ autoLocation: null, system: "daybook" }),
}));

import { FlightProbePanel } from "./FlightProbePanel";

const zero: DevFlightProbeCounts = {
  google_rows: 0,
  google_with_a_zone: 0,
  gmail: 0,
  gmail_both_zones: 0,
  gmail_zones_differ: 0,
  gmail_flight_word: 0,
  gmail_flight_word_both_zones: 0,
  other_flight_word: 0,
  other_flight_word_zones_differ: 0,
  rule_gmail: 0,
  rule_gmail_zones: 0,
  rule_keyword: 0,
};

const probe: DevFlightProbe = {
  from: "2025-11-29T12:00:00Z",
  now: "2026-11-29T12:00:00Z",
  to: "2027-11-29T12:00:00Z",
  live_from: "2026-10-01T00:00:00Z",
  last_sync: null,
  past: { ...zero, google_rows: 812, gmail: 9, rule_gmail: 3 },
  past_live: { ...zero, google_rows: 140, google_with_a_zone: 131, gmail: 2, rule_gmail: 1 },
  upcoming: { ...zero, google_rows: 77, gmail_zones_differ: 1, rule_gmail_zones: 1 },
  legs: [
    {
      kind: "gmail",
      from_zone: "Europe/London",
      to_zone: "Europe/Paris",
      depart: "2026-11-27T08:00:00Z",
      arrive: "2026-11-27T09:20:00Z",
    },
    {
      kind: "gmail_zones",
      from_zone: "Europe/Paris",
      to_zone: "Europe/London",
      depart: "2026-12-04T17:13:00Z",
      arrive: "2026-12-04T18:30:00Z",
    },
    {
      kind: "keyword",
      from_zone: "Europe/London",
      to_zone: "America/New_York",
      depart: "2026-12-10T10:00:00Z",
      arrive: "2026-12-10T18:00:00Z",
    },
  ],
};

/** The same answer with fields the backend never sends (an id and a title on a leg): the panel
 *  draws only the fields it names, so a later backend change can't leak them through it. */
const leaky = {
  ...probe,
  legs: probe.legs.map((leg) => ({
    ...leg,
    id: "gcal:me@x.com:me@x.com:f1",
    summary: "Flight to Paris (BA304)",
  })),
} as DevFlightProbe;

const clock = (h: number, m: number) => formatClock(new Date(2000, 0, 15, h, m));

afterEach(() => {
  cleanup();
  ipc.devFlightProbe.mockReset();
});

describe("FlightProbePanel", () => {
  it("shows each count under a plain label, recent first", async () => {
    ipc.devFlightProbe.mockResolvedValue(probe);
    render(<FlightProbePanel />);
    const row = (label: string) =>
      within(screen.getByText(label).closest("tr")!)
        .getAllByRole("cell")
        .slice(1)
        .map((c) => c.textContent);
    await waitFor(() => expect(screen.getByText("Google events")).toBeTruthy());
    expect(row("Google events")).toEqual(["140", "812", "77"]);
    expect(row("Google events with a time zone")).toEqual(["131", "0", "0"]);
    expect(row("Accepted: Gmail flight")).toEqual(["1", "3", "0"]);
    expect(row("Accepted: Gmail, two time zones")).toEqual(["0", "0", "1"]);
    expect(screen.getByText(/Last full sync: never/)).toBeTruthy();
    expect(screen.getByRole("table", { name: "Event counts" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Last 365 days" }).getAttribute("colspan"),
    ).toBe("2");
    expect(screen.getByText(/sync once, then read again/)).toBeTruthy();
  });

  it("lists the flights found as rule, cities and each end's own time, with no ids", async () => {
    ipc.devFlightProbe.mockResolvedValue(leaky);
    render(<FlightProbePanel />);
    const table = await screen.findByRole("table", { name: "Flights found" });
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((r) =>
        within(r)
          .getAllByRole("cell")
          .map((c) => c.textContent),
      );
    expect(rows).toEqual([
      [
        "Gmail flight",
        "London",
        `27-11-2026 ${clock(8, 0)}`,
        "Paris",
        `27-11-2026 ${clock(10, 20)}`,
      ],
      [
        "Gmail, two time zones",
        "Paris",
        `04-12-2026 ${clock(18, 13)}`,
        "London",
        `04-12-2026 ${clock(18, 30)}`,
      ],
      [
        "Typed flight",
        "London",
        `10-12-2026 ${clock(10, 0)}`,
        "New York",
        `10-12-2026 ${clock(13, 0)}`,
      ],
    ]);
    expect(document.body.textContent).not.toMatch(/@|gcal:|BA304/);
  });

  it("says when the last full sync was", async () => {
    ipc.devFlightProbe.mockResolvedValue({ ...probe, last_sync: "2026-11-29T11:45:00.000Z" });
    render(<FlightProbePanel />);
    expect(
      await screen.findByText(`Last full sync: ${formatDateTime("2026-11-29T11:45:00.000Z")}`),
    ).toBeTruthy();
  });

  it("says when no flights were found, reads again on request, and shows a failure", async () => {
    ipc.devFlightProbe.mockResolvedValueOnce({ ...probe, legs: [] });
    render(<FlightProbePanel />);
    expect(await screen.findByText(/No flights found/)).toBeTruthy();
    ipc.devFlightProbe.mockRejectedValueOnce("store locked");
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));
    expect(await screen.findByText("store locked")).toBeTruthy();
    expect(ipc.devFlightProbe).toHaveBeenCalledTimes(2);
  });

  it("adds one line on the location, from a peek: off, or the state line", async () => {
    ipc.devFlightProbe.mockResolvedValue(probe);
    render(<FlightProbePanel />);
    expect((await screen.findByTestId("probe-location")).textContent).toBe("Location: off");
    expect(ipc.locationZone).toHaveBeenCalledWith("peek");
    cleanup();
    ipc.locationZone.mockResolvedValueOnce({
      reads: [],
      status: "unavailable",
      checked_at: "2026-11-29T11:45:00Z",
    } as never);
    render(<FlightProbePanel />);
    await waitFor(() =>
      expect(screen.getByTestId("probe-location").textContent).toBe(
        "Location: Not available on this system yet",
      ),
    );
  });
});
