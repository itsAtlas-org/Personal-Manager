// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The travel line in the zone strip (travel check §2): its words and tooltip, "Not now" for 12 hours
// (and across windows), "Not on this flight" only while the flight is the only source, and "Show
// {City} time too" only where zone columns are drawn and none keeps the zone's clocks, with the
// Replace list when both extra columns are in use. The shared time context is a stand-in; the clock
// is faked (Date and the minute tick), fixed in winter, so nothing depends on today or the machine.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TravelFinding } from "../lib/travelCheck";
import { TRAVEL_DISMISSED_KEY, TRAVEL_NOT_THERE_KEY } from "../lib/travelCheck";
import type { ZoneNotice as ZoneNoticeValue } from "../lib/timeZoneMode";

const env = vi.hoisted(() => ({
  time: null as null | {
    notice: unknown;
    noticeUnderTravel: unknown;
    zoneChange: null;
    settleZoneChange: () => void;
    silenceLeg: (id: string) => void;
  },
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ autoLocation: null, system: "daybook" }),
}));
vi.mock("../theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOptionalUserTime: () => env.time,
}));

import { ZoneNotice, type ExtraZoneControls } from "./ZoneNotice";

const NOW = new Date("2026-01-15T12:00:00Z");
const H = 3_600_000;
const LEG = "gcal:me@x.com:me@x.com:f1";
const paris: TravelFinding = {
  zone: "Europe/Paris",
  sources: ["flight"],
  landed: { at: "2026-01-15T09:20:00Z", day: "today", kind: "gmail" },
  legId: LEG,
};
const silenceLeg = vi.fn();

/** The travel line for `finding`; `under` is what shows once it is put away (Manual's own line). */
function travel(
  finding: TravelFinding = paris,
  device = "Europe/London",
  under: ZoneNoticeValue | null = null,
) {
  const notice: ZoneNoticeValue = { kind: "travel", finding, device };
  env.time = {
    notice,
    noticeUnderTravel: under,
    zoneChange: null,
    settleZoneChange: vi.fn(),
    silenceLeg,
  };
}

function columns(saved: string[], local = "Europe/London") {
  const zones = {
    saved,
    local,
    accountHome: null,
    onAdd: vi.fn<(zone: string, replace?: string) => void>(),
    onAnswered: vi.fn<() => void>(),
  };
  return zones satisfies ExtraZoneControls;
}

const line = () => screen.queryByTestId("zone-notice");
const button = (name: string) => screen.queryByRole("button", { name });

// jsdom ships no ResizeObserver; the Replace list's popover builds one.
beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(NOW);
  localStorage.clear();
  silenceLeg.mockReset();
  travel();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the travel line", () => {
  it("says what the calendar has, with what told PM in its tooltip, announced, no settings button", () => {
    render(<ZoneNotice onOpenSettings={vi.fn()} />);
    const strip = line();
    expect(strip?.textContent).toMatch(
      /^Your calendar has a flight arriving in Paris at .+ Paris time, today\. This computer is still on London time, 1 hour behind Paris\./,
    );
    expect(strip?.getAttribute("role")).toBe("status");
    expect(strip?.getAttribute("data-help")).toBe("zone-travel");
    expect(screen.getByTitle("Seen from: a flight in your calendar")).toBeTruthy();
    expect(button("Time zone settings")).toBeNull();
  });

  it("Not now puts it away for 12 hours, then it comes back", async () => {
    render(<ZoneNotice />);
    fireEvent.click(button("Not now")!);
    expect(line()).toBeNull();
    expect(localStorage.getItem(TRAVEL_DISMISSED_KEY)).not.toMatch(/@/);
    await act(async () => {
      vi.advanceTimersByTime(12 * H - 60_000);
    });
    expect(line()).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(line()).not.toBeNull();
  });

  it("comes back at once for another zone, and goes when another window puts it away", () => {
    const { rerender } = render(<ZoneNotice />);
    fireEvent.click(button("Not now")!);
    expect(line()).toBeNull();
    travel({ ...paris, zone: "Europe/Madrid" });
    rerender(<ZoneNotice />);
    expect(line()?.textContent).toContain("arriving in Madrid");

    // The other window's "Not now" for Madrid reaches this one through `storage`.
    const stored = localStorage.getItem(TRAVEL_DISMISSED_KEY);
    act(() => {
      localStorage.setItem(TRAVEL_DISMISSED_KEY, stored!.replace("Europe/Paris", "Europe/Madrid"));
      window.dispatchEvent(new StorageEvent("storage", { key: TRAVEL_DISMISSED_KEY }));
    });
    expect(line()).toBeNull();
  });

  it("shows Manual's own line once the travel line is put away, under its own ✕", () => {
    const manual: ZoneNoticeValue = {
      kind: "mismatch",
      saved: "Asia/Tokyo",
      device: "Europe/London",
    };
    travel(paris, "Europe/London", manual);
    render(<ZoneNotice />);
    expect(line()?.textContent).toContain("arriving in Paris");
    fireEvent.click(button("Not now")!);
    expect(line()?.textContent).toContain("PM’s “today” and due dates follow Asia/Tokyo");
    fireEvent.click(button("Dismiss")!);
    expect(line()).toBeNull();
  });

  it("hands focus past the strip where no zone columns are drawn, and to the zone row where they are", () => {
    const view = (
      <>
        <ZoneNotice />
        <button type="button">Next control</button>
      </>
    );
    render(view);
    button("Not now")!.focus();
    fireEvent.click(button("Not now")!);
    expect(line()).toBeNull();
    expect(document.activeElement).toBe(button("Next control"));

    cleanup();
    localStorage.clear();
    render(view);
    fireEvent.click(button("Not on this flight")!);
    expect(document.activeElement).toBe(button("Next control"));

    cleanup();
    localStorage.clear();
    const zones = columns(["Asia/Tokyo"]);
    render(<ZoneNotice extraZones={zones} />);
    fireEvent.click(button("Not now")!);
    expect(zones.onAnswered).toHaveBeenCalledTimes(1);
  });

  it("offers Not on this flight only while the flight is the only source", () => {
    const { rerender } = render(<ZoneNotice />);
    fireEvent.click(button("Not on this flight")!);
    expect(silenceLeg).toHaveBeenCalledWith(LEG);
    travel({ ...paris, sources: ["location", "flight"] });
    rerender(<ZoneNotice />);
    expect(line()).not.toBeNull();
    expect(button("Not on this flight")).toBeNull();
    // A trip Gmail's zones alone made is called a trip.
    travel({ ...paris, landed: { ...paris.landed!, kind: "gmail_zones" } });
    rerender(<ZoneNotice />);
    expect(button("Not on this trip")).not.toBeNull();
    expect(localStorage.getItem(TRAVEL_NOT_THERE_KEY)).toBeNull();
  });
});

describe("Show {City} time too", () => {
  it("is not offered where no zone columns are drawn (Focus)", () => {
    render(<ZoneNotice />);
    expect(line()).not.toBeNull();
    expect(button("Show Paris time too")).toBeNull();
  });

  it("adds the zone in a free slot, and hands focus on", () => {
    const zones = columns(["Asia/Tokyo"]);
    render(<ZoneNotice extraZones={zones} />);
    fireEvent.click(button("Show Paris time too")!);
    expect(zones.onAdd).toHaveBeenCalledWith("Europe/Paris", undefined);
    expect(zones.onAnswered).toHaveBeenCalled();
  });

  it("goes once a column keeps the zone's clocks, while the line stays", () => {
    // The second has both extra columns in use: still no Replace list, since Berlin keeps Paris's
    // clocks already.
    for (const saved of [["Europe/Paris"], ["Europe/Berlin", "Asia/Tokyo"]]) {
      render(<ZoneNotice extraZones={columns(saved)} />);
      expect(line(), saved.join()).not.toBeNull();
      expect(button("Show Paris time too"), saved.join()).toBeNull();
      expect(button("Replace an extra zone with Paris…"), saved.join()).toBeNull();
      cleanup();
    }
    // The control: with neither keeping Paris's clocks, the list is offered.
    render(<ZoneNotice extraZones={columns(["Asia/Tokyo", "Australia/Sydney"])} />);
    expect(button("Replace an extra zone with Paris…")).not.toBeNull();
  });

  it("with both extra columns in use, replaces only the visible one picked", async () => {
    const zones = columns(["Asia/Tokyo", "Australia/Sydney"]);
    render(<ZoneNotice extraZones={zones} />);
    expect(button("Show Paris time too")).toBeNull();
    fireEvent.click(button("Replace an extra zone with Paris…")!);
    expect(screen.getByRole("group", { name: "Replace an extra zone with Paris" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Replace Sydney" }));
    expect(zones.onAdd).toHaveBeenCalledWith("Europe/Paris", "Australia/Sydney");
  });

  it("names the zone each line's list adds, when the keep-home offer shows too", () => {
    travel();
    env.time = {
      ...env.time!,
      zoneChange: { prev: "Asia/Shanghai", next: "Europe/London", home: "Asia/Shanghai" } as never,
    };
    render(<ZoneNotice extraZones={columns(["Asia/Tokyo", "Australia/Sydney"])} />);
    expect(button("Replace an extra zone with Paris…")).not.toBeNull();
    expect(button("Replace an extra zone with Shanghai…")).not.toBeNull();
  });

  it("counts a saved zone nobody can see (the computer's own) as a free slot", () => {
    const zones = columns(["Europe/London", "Asia/Tokyo"]);
    render(<ZoneNotice extraZones={zones} />);
    fireEvent.click(button("Show Paris time too")!);
    expect(zones.onAdd).toHaveBeenCalledWith("Europe/Paris", undefined);
  });

  it("is not offered for a zone this webview can't read, which is compared by name", () => {
    travel({ ...paris, zone: "Mars/Olympus_Mons" });
    render(<ZoneNotice extraZones={columns([])} />);
    expect(line()?.textContent).toContain("arriving in Olympus Mons.");
    expect(button("Show Olympus Mons time too")).toBeNull();
  });
});
