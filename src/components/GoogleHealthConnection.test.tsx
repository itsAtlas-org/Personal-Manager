// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Connectors › Google › Health over a stubbed backend: made-up accounts only.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import type { HealthAccount } from "../lib/types";
import { ConnectorSummaryContext } from "./connectorSummary";

const ipc = vi.hoisted(() => ({
  googleHealthAccounts: vi.fn(),
  linkGoogleHealth: vi.fn(),
  unlinkGoogleHealth: vi.fn(),
  googleSavedProjects: vi.fn(),
}));
vi.mock("../lib/ipc", () => ({
  ...ipc,
  onHealthChanged: vi.fn(async () => () => {}),
  connectDrive: vi.fn(),
  connectGoogleCalendarAccount: vi.fn(),
  linkGoogleMail: vi.fn(),
}));

import { GoogleHealthConnection } from "./GoogleHealthConnection";

const MIA = "mia@gmail.example";
const account = (over: Partial<HealthAccount> = {}): HealthAccount => ({
  email: MIA,
  parts: { activity: true, sleep: true, body: true },
  needs_reconnect: false,
  reading: false,
  back_to: "2019-03-02",
  whole: true,
  error: null,
  last_synced_at: "2026-12-29T09:00:00Z",
  held: {
    kind: "google",
    read_at: 1,
    sleeps: 1,
    workouts: 1204,
    days: 2500,
    moods: 0,
    first: "2019-03-02",
    last: "2025-12-29",
  },
  ...over,
});

const report = vi.fn();
function Host({ configured }: { configured: boolean }) {
  const [outcome, setOutcome] = useState<GoogleGrantOutcome | null>(null);
  return (
    <ConnectorSummaryContext value={report}>
      <GoogleHealthConnection
        configured={configured}
        refreshSignal={0}
        grantOutcome={outcome}
        onGrantOutcome={setOutcome}
      />
    </ConnectorSummaryContext>
  );
}
const show = async (list: HealthAccount[], configured = true) => {
  ipc.googleHealthAccounts.mockResolvedValue(list);
  render(<Host configured={configured} />);
  await act(async () => {});
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  vi.clearAllMocks();
  ipc.linkGoogleHealth.mockResolvedValue(MIA);
  ipc.googleSavedProjects.mockResolvedValue([]);
});
afterEach(cleanup);

describe("Google Health in Settings", () => {
  it("says what PM reads and where it stays before the button that opens Google", async () => {
    await show([]);
    const said = text();
    const button = said.indexOf("Link Google Health");
    for (const words of [
      "steps, distance, active minutes, energy, workouts, sleep, weight, body fat, VO2 max, resting heart rate, heart rate variability, and breathing, blood oxygen and skin temperature asleep",
      "no routes, no heart traces, no cycles, no symptoms",
      "encrypted on this computer",
      "No AI model sees them, unless you let the assistant",
    ]) {
      expect(said).toContain(words);
      expect(said.indexOf(words)).toBeLessThan(button);
    }
    await press("Link Google Health");
    expect(ipc.linkGoogleHealth).toHaveBeenCalledWith({ adding: true });
  });

  it("asks for nothing while the Google sign-in isn't set up", async () => {
    await show([], false);
    expect(screen.queryByRole("button", { name: "Link Google Health" })).toBeNull();
  });

  it("says how much there is and how far the first copy has come", async () => {
    await show([account()]);
    expect(text()).toContain("2,500 days, 1,204 workouts and 1 sleep, from 02-03-2019");
    cleanup();
    await show([account({ reading: true, whole: false, back_to: "2023-07-01" })]);
    expect(text()).toContain("back to 01-07-2023 so far");
  });

  it("names what was left out on Google's page and asks again for that account", async () => {
    await show([account({ parts: { activity: true, sleep: false, body: false } })]);
    expect(text()).toContain("You didn’t let PM read sleep and body measurements");
    await press(`Ask Google again for ${MIA}`);
    expect(ipc.linkGoogleHealth).toHaveBeenCalledWith({ reconnect: MIA });
  });

  it("links to the page of an API that is off", async () => {
    await show([
      account({
        error:
          "The Google Health API isn't turned on in your Google Cloud project. Turn it on, wait a minute, then sync again.",
      }),
    ]);
    const links = screen.getAllByRole("link", { name: "Open the Google Health API" });
    expect(links[0].getAttribute("href")).toContain("health.googleapis.com");
  });

  it("removes an account only after a yes", async () => {
    ipc.unlinkGoogleHealth.mockResolvedValue({ kept_for: ["calendar"], calendar_write: false });
    await show([account({ needs_reconnect: true })]);
    expect(text()).toContain("PM is signed out");
    await press(`Remove the health data of ${MIA}`);
    expect(ipc.unlinkGoogleHealth).not.toHaveBeenCalled();
    await press("Remove");
    expect(ipc.unlinkGoogleHealth).toHaveBeenCalledWith(MIA);
    expect(text()).toContain(`Disconnected ${MIA} from Google Health`);
  });
});
