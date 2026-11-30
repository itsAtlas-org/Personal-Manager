// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The main window keeps the stored time zone following this computer (#1172), and both windows show
// the zone notice. The backend is a two-key fake that `followTimeZone` writes to as the real command
// does (nothing on Manual, a refusal for a zone it can't use, Auto recorded where no mode was, what
// it did and the setting before handed back), so a write that lands is read back exactly as the real
// store would hand it over. `TZ` (`vi.stubEnv`) stands in for the computer's zone. The minute tick
// is a faked `setInterval` where a test needs one, never the time of day.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlightEvidence, FlightLeg, FollowOutcome, TimeZoneSetting } from "../lib/types";

const backend = vi.hoisted(() => ({
  stored: { zone: "", mode: null } as TimeZoneSetting,
  os: null as string | null,
  refuse: false,
  // The calendar's flights (`flight_evidence`), and the mirror's events the provider listens to.
  legs: [] as FlightLeg[],
  synced: null as null | (() => void),
  written: null as null | (() => void),
}));
const ipc = vi.hoisted(() => ({
  getTimeZoneSetting: vi.fn(async () => ({ ...backend.stored })),
  followTimeZone: vi.fn(async (device: string): Promise<FollowOutcome> => {
    const previous = { ...backend.stored };
    if (previous.mode === "manual") return { outcome: "manual" };
    if (backend.refuse) return { outcome: "refused" };
    backend.stored = { zone: device, mode: "auto" };
    return { outcome: previous.zone === device ? "unchanged" : "followed", previous };
  }),
  osTimeZone: vi.fn(async (): Promise<string | null> => backend.os),
  flightEvidence: vi.fn(async (): Promise<FlightEvidence> => ({ legs: backend.legs, hint: false })),
  onCalendarSynced: vi.fn(async (handler: () => void) => {
    backend.synced = handler;
    return () => {};
  }),
  onCalendarWriteLanded: vi.fn(async (handler: () => void) => {
    backend.written = handler;
    return () => {};
  }),
  // The location opt-in (UserTimeContext.location.test.tsx covers it): off here.
  getTravelLocation: vi.fn(async () => false),
  setTravelLocation: vi.fn(async (on: boolean) => on),
  locationZone: vi.fn(async () => ({ reads: [], status: "not_opted_in", checked_at: null })),
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ autoLocation: null, system: "slate" }),
}));

import { ZoneNotice } from "../components/ZoneNotice";
import { isSettingWrite } from "../lib/settingsSaved";
import { readZoneWas } from "../lib/timeZoneMode";
import { legKey, TRAVEL_NOT_THERE_KEY } from "../lib/travelCheck";
import { UserTimeProvider, useUserTime, type UserTimeSurface } from "./UserTimeContext";

function Probe() {
  const t = useUserTime();
  return (
    <p data-testid="probe">
      {t.timeZone}|{t.mode ?? "none"}|{t.deviceZone ?? "none"}
    </p>
  );
}

const settle = async (n = 4) => {
  for (let i = 0; i < n; i++) await act(async () => {});
};

/** The minute tick (after `fakeTick()`), and what it leads to. */
const minute = async () => {
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  await settle();
};
const fakeTick = () => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

async function mount(surface?: UserTimeSurface, onOpenSettings?: () => void) {
  render(
    <UserTimeProvider surface={surface}>
      <Probe />
      <ZoneNotice onOpenSettings={onOpenSettings} />
    </UserTimeProvider>,
  );
  // The read, the write it leads to, and the read-back after it.
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  backend.stored = { zone: "", mode: null };
  backend.os = null;
  backend.refuse = false;
  backend.legs = [];
  backend.synced = null;
  backend.written = null;
  vi.stubEnv("TZ", "Europe/Paris");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the main window's reconcile", () => {
  it("switches an upgrade's stale zone to the computer's, records Auto, and remembers the old one", async () => {
    backend.stored = { zone: "Asia/Shanghai", mode: null };
    const changed = vi.fn();
    window.addEventListener("pm:settings-changed", changed);
    await mount("main");
    window.removeEventListener("pm:settings-changed", changed);

    expect(ipc.followTimeZone).toHaveBeenCalledTimes(1);
    expect(ipc.followTimeZone).toHaveBeenCalledWith("Europe/Paris");
    expect(backend.stored).toEqual({ zone: "Europe/Paris", mode: "auto" });
    expect(readZoneWas()).toBe("Asia/Shanghai");
    // Read back by the provider itself, so `timeZone` (the meeting strip's and People's) is current.
    expect(screen.getByTestId("probe").textContent).toBe("Europe/Paris|auto|Europe/Paris");
    // A background write says nothing an open Settings would take for "Saved" (review n3): no
    // settings event, and the command's name isn't a `set_*` the invoke wrapper announces.
    expect(changed).not.toHaveBeenCalled();
    expect(isSettingWrite("follow_time_zone")).toBe(false);
  });

  it("records Auto on an upgrade already in the computer's zone, with nothing to say", async () => {
    backend.stored = { zone: "Europe/Paris", mode: null };
    await mount("main");
    expect(ipc.followTimeZone).toHaveBeenCalledTimes(1);
    expect(backend.stored).toEqual({ zone: "Europe/Paris", mode: "auto" });
    expect(readZoneWas()).toBeNull();
  });

  it("says nothing once when the old zone was another name for the computer's (review n5)", async () => {
    vi.stubEnv("TZ", "Asia/Kolkata");
    // ICU names this place either way (Node's says Asia/Calcutta today): store the other name.
    const device = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const other = device === "Asia/Kolkata" ? "Asia/Calcutta" : "Asia/Kolkata";
    backend.stored = { zone: other, mode: null };
    await mount("main");
    expect(backend.stored).toEqual({ zone: device, mode: "auto" });
    expect(readZoneWas()).toBeNull();
  });

  it("on Auto, follows a trip as soon as the window is looked at again", async () => {
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
    await mount("main");
    expect(ipc.followTimeZone).not.toHaveBeenCalled();

    vi.stubEnv("TZ", "America/New_York");
    fireEvent.focus(window);
    await settle();
    expect(ipc.followTimeZone).toHaveBeenCalledWith("America/New_York");
    expect(backend.stored.zone).toBe("America/New_York");
    expect(screen.getByTestId("probe").textContent).toBe("America/New_York|auto|America/New_York");
    // A trip on Auto is not an upgrade: nothing for Settings to say.
    expect(readZoneWas()).toBeNull();
  });

  it("never asks to overwrite a Manual zone", async () => {
    backend.stored = { zone: "Europe/London", mode: "manual" };
    await mount("main");
    expect(ipc.followTimeZone).not.toHaveBeenCalled();
    expect(backend.stored).toEqual({ zone: "Europe/London", mode: "manual" });
  });

  it("doesn't write from the pop-out Calendar or the briefing panel, and the briefing asks no OS", async () => {
    backend.stored = { zone: "Asia/Shanghai", mode: null };
    await mount("calendar");
    expect(ipc.osTimeZone).toHaveBeenCalled();
    cleanup();
    ipc.osTimeZone.mockClear();
    await mount(undefined);
    expect(ipc.osTimeZone).not.toHaveBeenCalled();
    expect(ipc.followTimeZone).not.toHaveBeenCalled();
  });

  it("asks once for a zone the backend refuses, even when the stored setting changes after", async () => {
    backend.stored = { zone: "Europe/London", mode: "auto" };
    backend.refuse = true;
    await mount("main");
    expect(ipc.followTimeZone).toHaveBeenCalledTimes(1);
    // Another window changes the stored zone: a new setting re-runs the reconcile, and only the
    // remembered refusal stops it asking for this computer's zone again (review m6).
    backend.stored = { zone: "Europe/Rome", mode: "auto" };
    fireEvent.focus(window);
    await settle();
    expect(screen.getByTestId("probe").textContent).toBe("Europe/Rome|auto|Europe/Paris");
    expect(ipc.followTimeZone).toHaveBeenCalledTimes(1);

    // The computer moves to a zone the backend knows: that one is followed.
    backend.refuse = false;
    vi.stubEnv("TZ", "America/New_York");
    fireEvent.focus(window);
    await settle();
    expect(ipc.followTimeZone).toHaveBeenCalledTimes(2);
    expect(backend.stored.zone).toBe("America/New_York");
  });

  it("asks again on the minute tick after a write that failed for another reason (verify N2)", async () => {
    fakeTick();
    backend.stored = { zone: "Europe/London", mode: "auto" };
    ipc.followTimeZone.mockRejectedValueOnce("The store isn't open.");
    await mount("main");
    expect(ipc.followTimeZone).toHaveBeenCalledTimes(1);
    expect(backend.stored.zone).toBe("Europe/London");

    await minute();
    expect(ipc.followTimeZone).toHaveBeenCalledTimes(2);
    expect(backend.stored).toEqual({ zone: "Europe/Paris", mode: "auto" });
    // In step now: the next tick asks nothing.
    await minute();
    expect(ipc.followTimeZone).toHaveBeenCalledTimes(2);
  });

  it("doesn't follow a webview that says UTC while the OS names another zone (verify V3)", async () => {
    // The webview fell back to UTC; the computer is in Paris.
    vi.stubEnv("TZ", "UTC");
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
    backend.os = "Europe/Paris";
    await mount("main");
    expect(ipc.osTimeZone).toHaveBeenCalled();
    expect(ipc.followTimeZone).not.toHaveBeenCalled();
    expect(backend.stored).toEqual({ zone: "Europe/Paris", mode: "auto" });
  });

  it("follows UTC once the OS agrees, and not before it has answered (verify V3)", async () => {
    vi.stubEnv("TZ", "Etc/UTC");
    const device = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
    let answer: (zone: string | null) => void = () => {};
    ipc.osTimeZone.mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          answer = resolve;
        }),
    );
    await mount("main");
    expect(ipc.followTimeZone).not.toHaveBeenCalled();

    await act(async () => answer("Etc/UTC"));
    await settle();
    expect(ipc.followTimeZone).toHaveBeenCalledTimes(1);
    expect(ipc.followTimeZone).toHaveBeenCalledWith(device);
  });
});

describe("the zone notice", () => {
  it("says which zone follows what when Manual differs, with a way to Settings", async () => {
    backend.stored = { zone: "Europe/London", mode: "manual" };
    const open = vi.fn();
    await mount("main", open);
    expect(screen.getByTestId("zone-notice").textContent).toContain(
      "PM’s “today” and due dates follow Europe/London, chosen in Settings; the calendar’s times follow this computer, on Europe/Paris.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Time zone settings" }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("says when Auto couldn't follow a zone the backend refused (review m4)", async () => {
    backend.stored = { zone: "Europe/London", mode: "auto" };
    backend.refuse = true;
    const open = vi.fn();
    await mount("main", open);
    expect(screen.getByTestId("zone-notice").textContent).toContain(
      "This computer is on Europe/Paris, a time zone PM doesn’t know yet, so PM’s “today” and due dates still follow Europe/London.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Time zone settings" }));
    expect(open).toHaveBeenCalledTimes(1);
    // It asks for something, so it can't be put away (verify N8).
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("puts the Manual line away until either zone changes (verify N8)", async () => {
    backend.stored = { zone: "Europe/London", mode: "manual" };
    await mount("main");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("zone-notice")).toBeNull();
    // Put away on this computer: the next visit to the tab doesn't show it either.
    cleanup();
    await mount("main");
    expect(screen.queryByTestId("zone-notice")).toBeNull();

    // The computer moves on: a new pair of zones, so the line is back.
    vi.stubEnv("TZ", "America/New_York");
    fireEvent.focus(window);
    await settle();
    expect(screen.getByTestId("zone-notice").textContent).toContain(
      "follow Europe/London, chosen in Settings; the calendar’s times follow this computer, on America/New_York.",
    );
  });

  it("hears of the Manual line put away in another window, and of it coming back (nit b)", async () => {
    backend.stored = { zone: "Europe/London", mode: "manual" };
    await mount("calendar");
    expect(screen.getByTestId("zone-notice")).toBeTruthy();
    const key = JSON.stringify(["mismatch", "Europe/London", "Europe/Paris"]);

    // The main window puts it away: the pop-out hears of it through `storage`.
    localStorage.setItem("pm.timeZone.mismatchDismissed", key);
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "pm.timeZone.mismatchDismissed" }));
    });
    expect(screen.queryByTestId("zone-notice")).toBeNull();

    // Another key changing says nothing about it.
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "pm.something.else" }));
    });
    expect(screen.queryByTestId("zone-notice")).toBeNull();

    localStorage.removeItem("pm.timeZone.mismatchDismissed");
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "pm.timeZone.mismatchDismissed" }));
    });
    expect(screen.getByTestId("zone-notice")).toBeTruthy();
  });

  it("keeps the same context through the minute tick while a notice shows (verify V4)", async () => {
    fakeTick();
    backend.stored = { zone: "Europe/London", mode: "manual" };
    let renders = 0;
    function Reader() {
      useUserTime();
      renders++;
      return null;
    }
    render(
      <UserTimeProvider surface="main">
        <Reader />
        <ZoneNotice />
      </UserTimeProvider>,
    );
    await settle();
    expect(screen.getByTestId("zone-notice")).toBeTruthy();
    const before = renders;
    // Every reader of the context (App among them) would draw again each minute otherwise.
    await minute();
    await minute();
    expect(renders).toBe(before);
    expect(screen.getByTestId("zone-notice")).toBeTruthy();
  });

  it("says nothing about the zone when the write failed for another reason", async () => {
    backend.stored = { zone: "Europe/London", mode: "auto" };
    ipc.followTimeZone.mockRejectedValueOnce("The store isn't open.");
    await mount("main");
    expect(ipc.followTimeZone).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("zone-notice")).toBeNull();
  });

  it("is absent on Auto and on Manual in the computer's own zone", async () => {
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
    await mount("main");
    expect(screen.queryByTestId("zone-notice")).toBeNull();
    cleanup();
    backend.stored = { zone: "Europe/Paris", mode: "manual" };
    await mount("calendar");
    expect(screen.queryByTestId("zone-notice")).toBeNull();
  });

  it("asks for a restart when the OS moved zone since launch and the webview didn't follow", async () => {
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
    backend.os = "Europe/Paris";
    await mount("calendar");
    // The reading PM started with, asked once at mount: nothing to say about it.
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("zone-notice")).toBeNull();

    backend.os = "Asia/Tokyo";
    fireEvent.focus(window);
    await settle(3);
    expect(screen.getByTestId("zone-notice").textContent).toBe(
      "This computer is now on Asia/Tokyo. Restart PM to follow your computer’s new time zone.",
    );
    // A restart can't be put away (verify N8).
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    // At most once a minute after that.
    fireEvent.focus(window);
    await act(async () => {});
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(2);
  });

  it("asks the OS again on the minute tick, with no focus at all (verify V5)", async () => {
    fakeTick();
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
    backend.os = "Europe/Paris";
    await mount("calendar");
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(1);

    // The zone moves while PM sits in view: no focus, no visibility change.
    backend.os = "Asia/Tokyo";
    await minute();
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("zone-notice").textContent).toContain("Restart PM");
    // Still at most once a minute: a focus straight after asks nothing.
    fireEvent.focus(window);
    await act(async () => {});
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(2);
  });

  it("asks the OS on two ticks in a row, though a timer comes a little early (verify m1)", async () => {
    // Dates faked too, so the time between reads is what the code sees.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
    backend.os = "Europe/Paris";
    await mount("calendar");
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(1);

    await minute();
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(2);
    // The next timer fires 20 ms short of a minute after the last read: still asks.
    vi.setSystemTime(Date.now() - 20);
    await minute();
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(3);
    // A focus straight after a read still asks nothing.
    fireEvent.focus(window);
    await act(async () => {});
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(3);
  });

  it("asks for no restart when the OS and the webview disagreed from launch (review m3)", async () => {
    // A stale /etc/timezone: the OS says Tokyo, the webview (rightly) Paris, and nothing changes.
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
    backend.os = "Asia/Tokyo";
    await mount("calendar");
    fireEvent.focus(window);
    await settle(3);
    expect(ipc.osTimeZone).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("zone-notice")).toBeNull();
  });

  it("asks for no restart when the webview caught up while the OS was being asked", async () => {
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
    backend.os = "Europe/Paris";
    await mount("calendar");
    // The focus reads the webview's zone (still Paris) first; it moves before the OS answers.
    ipc.osTimeZone.mockImplementationOnce(async () => {
      vi.stubEnv("TZ", "Asia/Tokyo");
      return "Asia/Tokyo";
    });
    fireEvent.focus(window);
    await settle(3);
    expect(screen.queryByTestId("zone-notice")).toBeNull();
  });

  it("drops the restart notice once the webview's zone catches up", async () => {
    backend.stored = { zone: "Europe/Paris", mode: "manual" };
    backend.os = "Europe/Paris";
    await mount("calendar");
    backend.os = "Asia/Tokyo";
    fireEvent.focus(window);
    await settle(3);
    expect(screen.getByTestId("zone-notice").textContent).toContain("Restart PM");

    vi.stubEnv("TZ", "Asia/Tokyo");
    document.dispatchEvent(new Event("visibilitychange"));
    await settle(3);
    // The restart line is gone; Manual Paris against Tokyo is now the line to show.
    expect(screen.getByTestId("zone-notice").textContent).toContain(
      "follow Europe/Paris, chosen in Settings; the calendar’s times follow this computer, on Asia/Tokyo.",
    );
  });
});

// Travel check §3: when this computer's zone changes, the Calendar (and the pop-out) offer to keep
// the home zone as an extra column. Noticed while PM is open and at launch (the last zone seen,
// `pm.timeZone.lastDevice`, against this one), shared between the windows, lasting one visit.
describe("the keep-home offer", () => {
  const LAST = "pm.timeZone.lastDevice";
  const MOVED = "pm.timeZone.moved";
  const ANSWERED = "pm.timeZone.homeOfferDismissed";
  const TRIP_HOME = "pm.timeZone.tripHome";
  const DAY = 86_400_000;
  /** The stored trip home's zone. */
  const tripHome = (): string | null =>
    (JSON.parse(localStorage.getItem(TRIP_HOME) ?? "null") as { zone?: string } | null)?.zone ??
    null;
  /** A trip home stored as started `daysAgo` days ago. */
  const startedTrip = (zone: string, daysAgo: number) =>
    localStorage.setItem(TRIP_HOME, JSON.stringify({ zone, since: Date.now() - daysAgo * DAY }));

  /** The strip as the Calendar draws it: the zones it owns, and this computer's zone from the
   *  shared context, as CalendarView passes them (`onAdd` records what is added, `onAnswered` that
   *  focus was handed on). */
  function CalendarStrip(props: {
    saved: string[];
    accountHome: string | null;
    onAdd: (zone: string, replace?: string) => void;
    onAnswered: () => void;
  }) {
    const local = useUserTime().deviceZone;
    return <ZoneNotice extraZones={{ ...props, local }} />;
  }
  async function mountCalendar(
    surface: UserTimeSurface | undefined,
    saved: string[] = [],
    accountHome: string | null = null,
    strict = false,
  ) {
    const onAdd = vi.fn();
    const onAnswered = vi.fn();
    const tree = (
      <UserTimeProvider surface={surface}>
        <CalendarStrip
          saved={saved}
          accountHome={accountHome}
          onAdd={onAdd}
          onAnswered={onAnswered}
        />
      </UserTimeProvider>
    );
    render(strict ? <StrictMode>{tree}</StrictMode> : tree);
    await settle();
    return { onAdd, onAnswered };
  }
  const offer = () => screen.queryByTestId("home-zone-offer");
  const storage = async (key: string) => {
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
  };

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
    backend.stored = { zone: "Europe/Paris", mode: "auto" };
  });

  it("offers it at launch when the computer moved while PM was closed, and announces it", async () => {
    localStorage.setItem(LAST, "Europe/London");
    await mountCalendar("main");
    expect(offer()?.textContent).toContain(
      "This computer moved to Paris time. Keep London time as an extra column?",
    );
    expect(offer()?.getAttribute("role")).toBe("status");
    expect(screen.getByRole("button", { name: "Keep London time" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "No thanks" })).toBeTruthy();
    expect(localStorage.getItem(LAST)).toBe("Europe/Paris");
  });

  it("names the Google account's home rather than the zone left", async () => {
    // A second hop: Paris to New York, with London as the Google account's zone.
    vi.stubEnv("TZ", "America/New_York");
    backend.stored = { zone: "America/New_York", mode: "auto" };
    localStorage.setItem(LAST, "Europe/Paris");
    await mountCalendar("main", [], "Europe/London");
    expect(offer()?.textContent).toContain(
      "This computer moved to New York time. Keep London time as an extra column?",
    );
  });

  it("still offers it under StrictMode, whose effects run twice", async () => {
    // The second run reads the zone the first just stored: it must not take that for a launch with
    // no change and clear the offer.
    localStorage.setItem(LAST, "Europe/London");
    await mountCalendar("main", [], null, true);
    expect(offer()?.textContent).toContain("Keep London time");
    expect(localStorage.getItem(MOVED)).not.toBeNull();
  });

  it("isn't shown again after a restart with no new change", async () => {
    // An offer left unanswered by the last visit, and the computer still in Paris.
    localStorage.setItem(LAST, "Europe/Paris");
    localStorage.setItem(MOVED, JSON.stringify({ prev: "Europe/London", next: "Europe/Paris" }));
    await mountCalendar("main");
    expect(localStorage.getItem(MOVED)).toBeNull();
    // The pop-out, opened after that launch, has nothing to offer either.
    await mountCalendar("calendar");
    expect(screen.queryAllByTestId("home-zone-offer")).toHaveLength(0);
  });

  it("stores the zone left as this trip's home on the first move", async () => {
    localStorage.setItem(LAST, "Europe/London");
    await mountCalendar("main");
    expect(tripHome()).toBe("Europe/London");
  });

  it("on a second hop with no Google zone, offers the trip's home, not the stop before", async () => {
    vi.stubEnv("TZ", "America/New_York");
    backend.stored = { zone: "America/New_York", mode: "auto" };
    localStorage.setItem(LAST, "Europe/Paris");
    localStorage.setItem(TRIP_HOME, "Europe/London");
    await mountCalendar("main");
    expect(offer()?.textContent).toContain(
      "This computer moved to New York time. Keep London time as an extra column?",
    );
    expect(tripHome()).toBe("Europe/London");
  });

  it("a trip home 60 days old has lapsed: the zone just left is offered, and a new trip starts", async () => {
    vi.stubEnv("TZ", "America/New_York");
    backend.stored = { zone: "America/New_York", mode: "auto" };
    localStorage.setItem(LAST, "Europe/Paris");
    startedTrip("Europe/London", 60);
    await mountCalendar("main");
    expect(offer()?.textContent).toContain("Keep Paris time");
    expect(tripHome()).toBe("Europe/Paris");
  });

  it("a trip home 59 days old is still the trip's home", async () => {
    vi.stubEnv("TZ", "America/New_York");
    backend.stored = { zone: "America/New_York", mode: "auto" };
    localStorage.setItem(LAST, "Europe/Paris");
    startedTrip("Europe/London", 59);
    await mountCalendar("main");
    expect(offer()?.textContent).toContain("Keep London time");
  });

  it("clears a lapsed trip home with no move at all", async () => {
    localStorage.setItem(LAST, "Europe/Paris");
    startedTrip("Europe/London", 61);
    await mountCalendar("main");
    expect(localStorage.getItem(TRIP_HOME)).toBeNull();
  });

  it("takes a trip home stored without a start as started now, and records it so", async () => {
    localStorage.setItem(LAST, "Europe/Paris");
    localStorage.setItem(TRIP_HOME, "Europe/London");
    const before = Date.now();
    await mountCalendar("main");
    const stored = JSON.parse(localStorage.getItem(TRIP_HOME) ?? "null") as {
      zone: string;
      since: number;
    };
    expect(stored.zone).toBe("Europe/London");
    expect(stored.since).toBeGreaterThanOrEqual(before);
  });

  it("offers nothing on the way home, and forgets the trip's home", async () => {
    vi.stubEnv("TZ", "Europe/London");
    backend.stored = { zone: "Europe/London", mode: "auto" };
    localStorage.setItem(LAST, "America/New_York");
    localStorage.setItem(TRIP_HOME, "Europe/London");
    await mountCalendar("main");
    expect(offer()).toBeNull();
    expect(localStorage.getItem(TRIP_HOME)).toBeNull();
  });

  it("offers nothing on the way home to the Google zone", async () => {
    vi.stubEnv("TZ", "Europe/London");
    backend.stored = { zone: "Europe/London", mode: "auto" };
    localStorage.setItem(LAST, "Europe/Paris");
    await mountCalendar("main", [], "Europe/London");
    expect(offer()).toBeNull();
  });

  it("offers it when the computer moves while PM is open", async () => {
    vi.stubEnv("TZ", "Europe/London");
    backend.stored = { zone: "Europe/London", mode: "auto" };
    await mountCalendar("main");
    expect(offer()).toBeNull();
    expect(localStorage.getItem(LAST)).toBe("Europe/London");

    vi.stubEnv("TZ", "Europe/Paris");
    fireEvent.focus(window);
    await settle();
    expect(offer()?.textContent).toContain("Keep London time");
  });

  it("offers nothing for a move to the same clocks", async () => {
    localStorage.setItem(LAST, "Europe/Berlin");
    await mountCalendar("main");
    expect(offer()).toBeNull();
  });

  it("doesn't take a webview's UTC for a trip until the OS agrees", async () => {
    // The computer is in Tokyo, whose clocks never match UTC's (so the date doesn't matter), and the
    // webview couldn't tell and says UTC.
    localStorage.setItem(LAST, "Asia/Tokyo");
    vi.stubEnv("TZ", "UTC");
    backend.os = "Asia/Tokyo";
    await mountCalendar("main");
    // No offer, and Tokyo is still the last zone seen.
    expect(offer()).toBeNull();
    expect(localStorage.getItem(LAST)).toBe("Asia/Tokyo");
  });

  it("the briefing panel neither notices nor keeps the zone", async () => {
    localStorage.setItem(LAST, "Europe/London");
    await mountCalendar(undefined);
    expect(offer()).toBeNull();
    expect(localStorage.getItem(LAST)).toBe("Europe/London");
  });

  it("the pop-out shows the offer the main window noticed, without clearing it", async () => {
    localStorage.setItem(LAST, "Europe/Paris");
    localStorage.setItem(MOVED, JSON.stringify({ prev: "Europe/London", next: "Europe/Paris" }));
    await mountCalendar("calendar");
    expect(offer()?.textContent).toContain("Keep London time");
    expect(localStorage.getItem(MOVED)).not.toBeNull();
  });

  it("goes when it is answered in the other window", async () => {
    localStorage.setItem(LAST, "Europe/Paris");
    const moved = JSON.stringify({ prev: "Europe/London", next: "Europe/Paris" });
    localStorage.setItem(MOVED, moved);
    await mountCalendar("calendar");
    expect(offer()).not.toBeNull();

    // Kept (or replaced) there: the change is settled.
    localStorage.removeItem(MOVED);
    await storage(MOVED);
    expect(offer()).toBeNull();

    // A new offer there reaches this window too; then No thanks there.
    localStorage.setItem(MOVED, moved);
    await storage(MOVED);
    expect(offer()).not.toBeNull();
    localStorage.setItem(
      ANSWERED,
      JSON.stringify([JSON.stringify(["Europe/London", "Europe/Paris"])]),
    );
    await storage(ANSWERED);
    expect(offer()).toBeNull();
  });

  it("Keep adds home as a column and settles the change in every window", async () => {
    localStorage.setItem(LAST, "Europe/London");
    const { onAdd, onAnswered } = await mountCalendar("main", ["Asia/Tokyo"]);
    fireEvent.click(screen.getByRole("button", { name: "Keep London time" }));
    await settle(1);
    expect(onAdd).toHaveBeenCalledWith("Europe/London", undefined);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(offer()).toBeNull();
    expect(localStorage.getItem(MOVED)).toBeNull();
  });

  it("No thanks is remembered for this pair, and the offer isn't shown again", async () => {
    localStorage.setItem(LAST, "Europe/London");
    const { onAdd, onAnswered } = await mountCalendar("main");
    fireEvent.click(screen.getByRole("button", { name: "No thanks" }));
    await settle(1);
    expect(onAdd).not.toHaveBeenCalled();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(offer()).toBeNull();
    // The trip's home stays: No thanks is about this pair of zones only.
    expect(tripHome()).toBe("Europe/London");
    expect(JSON.parse(localStorage.getItem(ANSWERED) ?? "[]")).toEqual([
      JSON.stringify(["Europe/London", "Europe/Paris"]),
    ]);
    // The same move again later: still answered.
    cleanup();
    localStorage.setItem(LAST, "Europe/London");
    await mountCalendar("main");
    expect(offer()).toBeNull();
  });

  it("with both extra columns in use, offers only the visible ones to replace", async () => {
    localStorage.setItem(LAST, "Europe/London");
    const { onAdd, onAnswered } = await mountCalendar("main", ["Asia/Tokyo", "Australia/Sydney"]);
    expect(screen.queryByRole("button", { name: "Keep London time" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replace an extra zone with London…" }));
    expect(screen.getByRole("button", { name: "Replace Tokyo" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Replace Sydney" }));
    await settle(1);
    expect(onAdd).toHaveBeenCalledWith("Europe/London", "Australia/Sydney");
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(offer()).toBeNull();
  });

  it("opening the Replace list from the keyboard puts focus in it; Escape hands it back", async () => {
    localStorage.setItem(LAST, "Europe/London");
    await mountCalendar("main", ["Asia/Tokyo", "Australia/Sydney"]);
    const trigger = screen.getByRole("button", { name: "Replace an extra zone with London…" });
    trigger.focus();
    // Enter or Space on a focused button is a click.
    fireEvent.click(trigger);
    // On the next frame, once the panel is placed and visible.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Replace Tokyo" })),
    );
    // The list is placed against the window (and clamped to it), not inside the strip, so a narrow
    // pane or the pop-out can't run it off an edge.
    expect(
      screen
        .getByRole("group", { name: "Replace an extra zone with London" })
        .closest('[data-testid="home-zone-offer"]'),
    ).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await settle(1);
    expect(screen.queryByRole("button", { name: "Replace Tokyo" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("counts an extra on the computer's own zone as free: a plain Keep, no list", async () => {
    localStorage.setItem(LAST, "Europe/London");
    const { onAdd } = await mountCalendar("main", ["Europe/Paris", "Asia/Tokyo"]);
    expect(screen.queryByRole("button", { name: "Replace an extra zone with London…" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep London time" }));
    expect(onAdd).toHaveBeenCalledWith("Europe/London", undefined);
  });

  it("isn't offered when a column already shows home's clocks", async () => {
    localStorage.setItem(LAST, "Europe/London");
    await mountCalendar("main", ["Europe/Lisbon"]);
    expect(offer()).toBeNull();
  });

  it("isn't offered where no extra columns are drawn (Focus)", async () => {
    localStorage.setItem(LAST, "Europe/London");
    render(
      <UserTimeProvider surface="main">
        <ZoneNotice />
      </UserTimeProvider>,
    );
    await settle();
    expect(offer()).toBeNull();
  });

  it("never hides a warning: the Manual line shows, and the offer under it", async () => {
    backend.stored = { zone: "Europe/London", mode: "manual" };
    localStorage.setItem(LAST, "Europe/London");
    await mountCalendar("main");
    const warning = screen.getByTestId("zone-notice");
    const line = offer();
    expect(warning.textContent).toContain("follow Europe/London, chosen in Settings");
    expect(line).not.toBeNull();
    // The warning first.
    expect(warning.compareDocumentPosition(line!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

// The travel line (travel check §1.6, §2): the calendar's flight says Tokyo, whose clocks never match
// London's or UTC's, so the real date doesn't matter; the leg landed four hours before now.
describe("the travel line", () => {
  const H = 3_600_000;
  const tokyo = (): FlightLeg => ({
    id: "gcal:me@x.com:me@x.com:nrt",
    from_zone: "Europe/London",
    to_zone: "Asia/Tokyo",
    depart: new Date(Date.now() - 16 * H).toISOString(),
    arrive: new Date(Date.now() - 4 * H).toISOString(),
    kind: "gmail",
  });
  const line = () => screen.queryByTestId("zone-notice");
  beforeEach(() => vi.stubEnv("TZ", "Europe/London"));

  it("warns, announced, when a flight landed in another zone (Auto)", async () => {
    backend.stored = { zone: "Europe/London", mode: "auto" };
    backend.legs = [tokyo()];
    await mount("main");
    expect(line()?.textContent).toMatch(/^Your calendar has a flight arriving in Tokyo at /);
    expect(line()?.getAttribute("role")).toBe("status");
  });

  it("warns on Manual too, in place of Manual's own line", async () => {
    backend.stored = { zone: "Asia/Shanghai", mode: "manual" };
    backend.legs = [tokyo()];
    await mount("main");
    expect(line()?.textContent).toContain("arriving in Tokyo");
    expect(line()?.textContent).not.toContain("PM’s “today”");
  });

  it("reads the flights again when a sync or a save rewrites the mirror", async () => {
    backend.stored = { zone: "Europe/London", mode: "auto" };
    await mount("calendar");
    expect(line()).toBeNull();
    backend.legs = [tokyo()];
    await act(async () => backend.synced?.());
    await settle();
    expect(line()?.textContent).toContain("arriving in Tokyo");
    backend.legs = [];
    await act(async () => backend.written?.());
    await settle();
    expect(line()).toBeNull();
  });

  it("is never read by the briefing panel", async () => {
    backend.stored = { zone: "Europe/London", mode: "auto" };
    backend.legs = [tokyo()];
    await mount(undefined);
    expect(ipc.flightEvidence).not.toHaveBeenCalled();
    expect(line()).toBeNull();
  });

  it("Not on this flight silences the leg here, and in the other window", async () => {
    backend.stored = { zone: "Europe/London", mode: "auto" };
    backend.legs = [tokyo()];
    await mount("main");
    fireEvent.click(screen.getByRole("button", { name: "Not on this flight" }));
    await settle();
    expect(line()).toBeNull();
    const kept = localStorage.getItem(TRAVEL_NOT_THERE_KEY);
    expect(kept).toBe(JSON.stringify([legKey(tokyo().id)]));

    // The other window: the leg is silenced there by the `storage` event.
    cleanup();
    localStorage.removeItem(TRAVEL_NOT_THERE_KEY);
    await mount("calendar");
    expect(line()).not.toBeNull();
    act(() => {
      localStorage.setItem(TRAVEL_NOT_THERE_KEY, kept!);
      window.dispatchEvent(new StorageEvent("storage", { key: TRAVEL_NOT_THERE_KEY }));
    });
    expect(line()).toBeNull();
  });

  it("doesn't take a webview's UTC for this computer's zone until the OS agrees", async () => {
    vi.stubEnv("TZ", "UTC");
    backend.os = "Asia/Tokyo";
    backend.stored = { zone: "UTC", mode: "manual" };
    backend.legs = [tokyo()];
    await mount("main");
    expect(line()).toBeNull();
  });

  it("takes UTC for this computer's zone once the OS says UTC too", async () => {
    vi.stubEnv("TZ", "UTC");
    backend.os = "UTC";
    backend.stored = { zone: "UTC", mode: "manual" };
    backend.legs = [tokyo()];
    await mount("main");
    expect(line()?.textContent).toContain("This computer is still on UTC time");
  });

  it("shows Manual's own line once the travel line is put away with Not now", async () => {
    backend.stored = { zone: "Asia/Shanghai", mode: "manual" };
    backend.legs = [tokyo()];
    await mount("main");
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(line()?.textContent).toContain("PM’s “today” and due dates follow Asia/Shanghai");
  });

  it("reads the flights on the minute tick: a landing's grace ending brings the line, no sync needed", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-11-28T12:00:00Z"));
    backend.stored = { zone: "Europe/London", mode: "auto" };
    // Landed 90 minutes ago: in the air for 30 more minutes (the 2-hour grace).
    backend.legs = [
      {
        ...tokyo(),
        depart: "2026-11-27T22:30:00Z",
        arrive: "2026-11-28T10:30:00Z",
      },
    ];
    await mount("main");
    expect(line()).toBeNull();
    expect(ipc.flightEvidence).toHaveBeenCalledTimes(1);
    await minute();
    expect(ipc.flightEvidence).toHaveBeenCalledTimes(2);
    fireEvent.focus(window);
    await settle();
    expect(ipc.flightEvidence).toHaveBeenCalledTimes(3);
    expect(line()).toBeNull();
    for (let i = 0; i < 29; i++) await minute();
    expect(line()?.textContent).toContain("arriving in Tokyo");
    expect(backend.synced).not.toBeNull();

    // A read that fails keeps the last answer.
    ipc.flightEvidence.mockRejectedValueOnce(new Error("locked"));
    await minute();
    expect(line()?.textContent).toContain("arriving in Tokyo");
  });
});
