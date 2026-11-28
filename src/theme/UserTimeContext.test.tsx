// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The main window keeps the stored time zone following this computer (#1172), and both windows show
// the zone notice. The backend is a two-key fake that `followTimeZone` writes to as the real command
// does (nothing on Manual, a refusal for a zone it can't use, Auto recorded where no mode was, what
// it did and the setting before handed back), so a write that lands is read back exactly as the real
// store would hand it over. `TZ` (`vi.stubEnv`) stands in for the computer's zone. The minute tick
// is a faked `setInterval` where a test needs one, never the time of day.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FollowOutcome, TimeZoneSetting } from "../lib/types";

const backend = vi.hoisted(() => ({
  stored: { zone: "", mode: null } as TimeZoneSetting,
  os: null as string | null,
  refuse: false,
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
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ autoLocation: null, system: "slate" }),
}));

import { ZoneNotice } from "../components/ZoneNotice";
import { isSettingWrite } from "../lib/settingsSaved";
import { readZoneWas } from "../lib/timeZoneMode";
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
