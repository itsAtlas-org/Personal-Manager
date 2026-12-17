// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The travel check's location in the shared time context (travel-check spec §1.5, §4.3): when the
// main window asks Rust for a read (30 s after launch and nothing before it, on focus, on a zone
// change, and one confirming read after a first read that would change the line), that it never asks
// while a flight is in the air, that the pop-out only peeks, that nothing is asked without the
// opt-in, that the opt-in is read again until it is known, and that a confirmed location warns on
// its own. `location_zone` is a fake of Rust's memory: a peek answers what is remembered, any other
// reason "reads" (`backend.fix`), keeping the two newest. Date and every timer are faked, fixed on
// 30-11-2026 with this computer on London.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlightEvidence, FlightLeg, LocationReason, LocationState } from "../lib/types";

const NOW = new Date("2026-11-30T12:00:00Z");
const S = 1000;
const M = 60 * S;
const H = 60 * M;
const empty = (): LocationState => ({ reads: [], status: "ok", checked_at: null });

/** One fix a read finds: its zones, and how old the system says it is. */
type Fix = { zones: string[]; age?: number };

const backend = vi.hoisted(() => ({
  optIn: false,
  legs: [] as FlightLeg[],
  hint: false,
  // What Rust remembers, and what a read finds (null: the read finds nothing new).
  memory: null as LocationState | null,
  fix: null as null | ((reason: string) => Fix | null),
  reasons: [] as string[],
  synced: null as null | (() => void),
}));
const notOptedIn = (): LocationState => ({ reads: [], status: "not_opted_in", checked_at: null });
const ipc = vi.hoisted(() => ({
  getTimeZoneSetting: vi.fn(async () => ({ zone: "Europe/London", mode: "auto" as const })),
  followTimeZone: vi.fn(async () => ({ outcome: "unchanged" as const, previous: null })),
  osTimeZone: vi.fn(async () => "Europe/London"),
  flightEvidence: vi.fn(),
  onCalendarSynced: vi.fn(async (handler: () => void) => {
    backend.synced = handler;
    return () => {};
  }),
  onCalendarWriteLanded: vi.fn(async () => () => {}),
  getTravelLocation: vi.fn(),
  setTravelLocation: vi.fn(),
  locationZone: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ autoLocation: null, system: "slate" }),
}));

import { ZoneNotice } from "../components/ZoneNotice";
import {
  LOCATION_CONFIRM_FIX_MS,
  LOCATION_CONFIRM_MS,
  LOCATION_LAUNCH_MS,
  UserTimeProvider,
  useUserTime,
  type UserTimeSurface,
} from "./UserTimeContext";

/** The switch, as Settings uses it, and what the context says of the opt-in. */
function Switch() {
  const t = useUserTime();
  const [failed, setFailed] = useState(false);
  const [checked, setChecked] = useState(false);
  const flip = (on: boolean) => () => void t.setTravelLocationOn(on).catch(() => setFailed(true));
  const again = () =>
    void t
      .checkTravelLocationAgain()
      .then(() => setChecked(true))
      .catch(() => setFailed(true));
  return (
    <>
      <button type="button" onClick={flip(true)}>
        location on
      </button>
      <button type="button" onClick={flip(false)}>
        location off
      </button>
      <button type="button" onClick={again}>
        check again
      </button>
      <p data-testid="opted-in">{String(t.travelLocation.optedIn)}</p>
      <p data-testid="location-state">{t.travelLocation.state ? "readings" : "none"}</p>
      <p data-testid="location-status">{t.travelLocation.state?.status ?? ""}</p>
      <p data-testid="failed">{failed ? "failed" : ""}</p>
      <p data-testid="checked">{checked ? "checked" : ""}</p>
    </>
  );
}

const settle = async (n = 4) => {
  for (let i = 0; i < n; i++) await act(async () => {});
};
const later = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await settle();
};

function tree(surface: UserTimeSurface) {
  return (
    <UserTimeProvider surface={surface}>
      <Switch />
      <ZoneNotice />
    </UserTimeProvider>
  );
}
async function mount(surface: UserTimeSurface = "main") {
  const view = render(tree(surface));
  await settle();
  return view;
}

const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const reads = (...r: [string, number][]): LocationState => ({
  reads: r.map(([zone, msAgo]) => ({ zones: [zone], at: at(msAgo) })),
  status: "ok",
  checked_at: at(0),
});
const line = () => screen.queryByTestId("zone-notice");
const text = (id: string) => screen.getByTestId(id).textContent;
/** The reasons asked so far, without the peeks. */
const asked = () => backend.reasons.filter((r) => r !== "peek");
/** Every read finds this zone, `age` old. */
const finds = (zone: string, age = S) => {
  backend.fix = () => ({ zones: [zone], age });
};
const paris: FlightLeg = {
  id: "leg",
  from_zone: "Europe/London",
  to_zone: "Europe/Paris",
  depart: "2026-11-30T07:00:00Z",
  arrive: "2026-11-30T08:20:00Z",
  kind: "gmail",
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  vi.setSystemTime(NOW);
  vi.stubEnv("TZ", "Europe/London");
  vi.clearAllMocks();
  localStorage.clear();
  backend.optIn = true;
  backend.legs = [];
  backend.hint = false;
  backend.memory = null;
  backend.fix = null;
  backend.reasons = [];
  backend.synced = null;
  // Implementations, set afresh each test, so a test's one-off rejection never leaks into the next.
  ipc.flightEvidence.mockImplementation(async (): Promise<FlightEvidence> => ({
    legs: backend.legs,
    hint: backend.hint,
  }));
  ipc.getTravelLocation.mockImplementation(async () => backend.optIn);
  ipc.setTravelLocation.mockImplementation(async (on: boolean) => {
    backend.optIn = on;
    backend.memory = null;
    return on;
  });
  ipc.locationZone.mockImplementation(async (reason: LocationReason): Promise<LocationState> => {
    backend.reasons.push(reason);
    if (!backend.optIn) return notOptedIn();
    const fix = reason !== "peek" ? backend.fix?.(reason) : null;
    if (fix) {
      const reading = { zones: fix.zones, at: at(fix.age ?? S) };
      backend.memory = {
        reads: [reading, ...(backend.memory?.reads ?? [])].slice(0, 2),
        status: "ok",
        checked_at: at(0),
      };
    }
    return backend.memory ?? empty();
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the timings", () => {
  it("waits 30 s at launch, and confirms no sooner than Rust's 10 minutes allow", () => {
    expect(LOCATION_LAUNCH_MS).toBe(30_000);
    expect(LOCATION_CONFIRM_MS).toBeGreaterThanOrEqual(10 * 60_000);
    // A confirming fix may be 5 minutes old (MAX_FIX_AGE) and must still be 10 minutes newer.
    expect(LOCATION_CONFIRM_FIX_MS).toBeGreaterThanOrEqual(15 * 60_000);
  });
});

describe("the opt-in", () => {
  it("asks no location at all without it, only the opt-in again on each focus", async () => {
    backend.optIn = false;
    await mount();
    await later(LOCATION_LAUNCH_MS + M);
    fireEvent.focus(window);
    vi.stubEnv("TZ", "Europe/Paris");
    fireEvent.focus(window);
    await later(2 * M);
    expect(ipc.locationZone).not.toHaveBeenCalled();
    // Read again on each focus (and on the follow write's re-read), never a location.
    expect(ipc.getTravelLocation.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("is read again on the next minute when the first read fails (a vault that boots locked)", async () => {
    ipc.getTravelLocation.mockRejectedValueOnce(new Error("store not open"));
    await mount();
    expect(text("opted-in")).toBe("null");
    expect(ipc.locationZone).not.toHaveBeenCalled();
    await later(M);
    expect(text("opted-in")).toBe("true");
    expect(backend.reasons).toContain("peek");
    // Its 30 s have passed, so the launch read follows at once.
    await later(0);
    expect(asked()).toEqual(["launch"]);
  });

  it("is read again when App says a locked vault opened (`pm:settings-changed`)", async () => {
    ipc.getTravelLocation.mockRejectedValue(new Error("store not open"));
    await mount();
    ipc.getTravelLocation.mockImplementation(async () => backend.optIn);
    act(() => {
      window.dispatchEvent(new Event("pm:settings-changed"));
    });
    await settle();
    expect(text("opted-in")).toBe("true");
  });

  it("goes off when Rust answers not opted in, and comes back when a later read says on", async () => {
    await mount();
    expect(text("opted-in")).toBe("true");
    backend.optIn = false;
    await later(M);
    expect(text("opted-in")).toBe("false");
    backend.optIn = true;
    fireEvent.focus(window);
    await settle();
    expect(text("opted-in")).toBe("true");
  });

  it("is read again by the pop-out on focus, which then peeks", async () => {
    backend.optIn = false;
    await mount("calendar");
    expect(ipc.locationZone).not.toHaveBeenCalled();
    backend.optIn = true;
    fireEvent.focus(window);
    await settle();
    expect(backend.reasons).toContain("peek");
    expect(asked()).toEqual([]);
  });
});

describe("when the main window asks for a read", () => {
  it("asks at launch after 30 seconds, then on focus and when this computer's zone changes", async () => {
    await mount();
    expect(asked()).toEqual([]);
    expect(backend.reasons).toContain("peek");
    await later(LOCATION_LAUNCH_MS - S);
    expect(asked()).toEqual([]);
    await later(S);
    expect(asked()).toEqual(["launch"]);
    fireEvent.focus(window);
    await settle();
    expect(asked()).toEqual(["launch", "focus"]);
    vi.stubEnv("TZ", "Europe/Paris");
    fireEvent.focus(window);
    await settle();
    expect(asked()).toContain("zone_change");
  });

  it("asks nothing on a focus or a zone change in the first 30 seconds: the launch comes first", async () => {
    await mount();
    await later(5 * S);
    fireEvent.focus(window);
    vi.stubEnv("TZ", "Europe/Paris");
    fireEvent.focus(window);
    await settle();
    expect(asked()).toEqual([]);
    await later(LOCATION_LAUNCH_MS);
    expect(asked()).toEqual(["launch"]);
  });

  it("asks for one launch read under StrictMode, whose effects run twice", async () => {
    render(<StrictMode>{tree("main")}</StrictMode>);
    await settle();
    await later(LOCATION_LAUNCH_MS + M);
    expect(asked()).toEqual(["launch"]);
  });

  it("asks for nothing but peeks while a flight is in the air", async () => {
    backend.legs = [{ ...paris, depart: at(H), arrive: at(-6 * H) }];
    await mount();
    await later(LOCATION_LAUNCH_MS + M);
    fireEvent.focus(window);
    await settle();
    expect(asked()).toEqual([]);
    expect(backend.reasons.length).toBeGreaterThan(0);
  });

  it("only peeks from the pop-out", async () => {
    await mount("calendar");
    await later(LOCATION_LAUNCH_MS + M);
    fireEvent.focus(window);
    vi.stubEnv("TZ", "Europe/Paris");
    fireEvent.focus(window);
    await later(M);
    expect(backend.reasons.length).toBeGreaterThan(1);
    expect(asked()).toEqual([]);
  });
});

describe("the confirming read", () => {
  /** Mount, and let the launch read find `zone`; returns the fix's own time. */
  async function launchFinding(zone: string, age = S) {
    await mount();
    finds(zone, age);
    await later(LOCATION_LAUNCH_MS);
    expect(asked()).toEqual(["launch"]);
    return Date.now() - age;
  }

  it("comes 15 minutes after the first fix, once, and confirms it", async () => {
    const fixAt = await launchFinding("Europe/Paris");
    expect(line()).toBeNull();
    await later(fixAt + LOCATION_CONFIRM_FIX_MS - Date.now() - S);
    expect(asked()).toEqual(["launch"]);
    await later(S);
    expect(asked()).toEqual(["launch", "confirm"]);
    expect(line()?.textContent).toContain("You seem to be in Paris");
    await later(LOCATION_CONFIRM_FIX_MS + M);
    expect(asked()).toEqual(["launch", "confirm"]);
  });

  it("confirms with a fix the system hands back 5 minutes old", async () => {
    await launchFinding("Europe/Paris", 0);
    finds("Europe/Paris", 5 * M);
    await later(LOCATION_CONFIRM_FIX_MS);
    expect(asked()).toEqual(["launch", "confirm"]);
    expect(line()?.textContent).toContain("You seem to be in Paris");
  });

  it("isn't asked for a read that changes nothing", async () => {
    await launchFinding("Europe/London");
    await later(LOCATION_CONFIRM_FIX_MS + M);
    expect(asked()).toEqual(["launch"]);
  });

  it("is asked for a lone read the hint already lets warn", async () => {
    backend.hint = true;
    await launchFinding("Europe/Paris");
    expect(line()?.textContent).toContain("You seem to be in Paris");
    await later(LOCATION_CONFIRM_FIX_MS);
    expect(asked()).toEqual(["launch", "confirm"]);
  });

  it("is armed by flights that land after the read", async () => {
    await launchFinding("Europe/London");
    await later(3 * M);
    backend.legs = [paris];
    await act(async () => backend.synced?.());
    await settle();
    // The flight says Paris; a confirmed London read would cancel it.
    expect(line()?.textContent).toContain("arriving in Paris");
    finds("Europe/London");
    await later(LOCATION_CONFIRM_FIX_MS);
    expect(asked()).toEqual(["launch", "confirm"]);
    expect(line()).toBeNull();
  });

  it("is moved on by a newer read that would change the line", async () => {
    await launchFinding("Europe/Paris");
    await later(5 * M);
    // A zone change (to Dublin, London's clocks) reads again: Paris, fresh.
    vi.stubEnv("TZ", "Europe/Dublin");
    fireEvent.focus(window);
    await settle();
    expect(asked()).toContain("zone_change");
    // Past when the first read's confirm was due: it was moved on, not left to fire as well.
    await later(11 * M);
    expect(asked()).not.toContain("confirm");
    await later(5 * M);
    expect(asked().filter((r) => r === "confirm")).toEqual(["confirm"]);
  });

  it("is dropped when a zone change makes it moot (the computer moved to Paris)", async () => {
    await launchFinding("Europe/Paris");
    backend.fix = null;
    vi.stubEnv("TZ", "Europe/Paris");
    fireEvent.focus(window);
    await settle();
    expect(asked()).toContain("zone_change");
    await later(LOCATION_CONFIRM_FIX_MS + M);
    expect(asked()).not.toContain("confirm");
  });

  it("is cleared on unmount while it waits", async () => {
    await launchFinding("Europe/Paris");
    cleanup();
    await later(LOCATION_CONFIRM_FIX_MS + M);
    expect(asked()).toEqual(["launch"]);
  });

  it("is cleared on opting out while it waits", async () => {
    await launchFinding("Europe/Paris");
    fireEvent.click(screen.getByRole("button", { name: "location off" }));
    await settle();
    await later(LOCATION_CONFIRM_FIX_MS + M);
    expect(asked()).toEqual(["launch"]);
  });

  it("follows each first read once: a confirm's own answer never asks for another", async () => {
    // Paris, then Tokyo, then Paris…: the answers keep disagreeing.
    const answers = ["Europe/Paris", "Asia/Tokyo", "Europe/Paris", "Asia/Tokyo"];
    backend.fix = () => ({ zones: [answers.shift() ?? "Europe/Paris"] });
    await mount();
    await later(LOCATION_LAUNCH_MS);
    await later(LOCATION_CONFIRM_FIX_MS);
    expect(asked()).toEqual(["launch", "confirm"]);
    await later(2 * LOCATION_CONFIRM_FIX_MS);
    expect(asked()).toEqual(["launch", "confirm"]);
  });

  it("stays at one when the readings drop for a while and a peek brings the same ones back", async () => {
    const answers = ["Europe/Paris", "Asia/Tokyo"];
    backend.fix = () => ({ zones: [answers.shift() ?? "Europe/Paris"] });
    await mount();
    await later(LOCATION_LAUNCH_MS);
    await later(LOCATION_CONFIRM_FIX_MS);
    expect(asked()).toEqual(["launch", "confirm"]);
    expect(text("location-state")).toBe("readings");
    // One ask fails (the store closed a moment): the readings go...
    ipc.locationZone.mockRejectedValueOnce(new Error("store not open"));
    await later(M);
    expect(text("location-state")).toBe("none");
    // ...and the next minute's peek brings the very same ones back.
    await later(M);
    expect(text("location-state")).toBe("readings");
    await later(2 * LOCATION_CONFIRM_FIX_MS);
    expect(asked()).toEqual(["launch", "confirm"]);
  });
});

describe("what the location says", () => {
  it("warns from a confirmed location even when the flights couldn't be read", async () => {
    ipc.flightEvidence.mockRejectedValue(new Error("store locked"));
    backend.memory = reads(["Europe/Paris", M], ["Europe/Paris", 20 * M]);
    await mount();
    expect(screen.getByTitle("Seen from: this computer’s location").textContent).toBe(
      "You seem to be in Paris, 1 hour ahead of this computer’s London time. " +
        "Change it in your computer’s date and time settings.",
    );
  });

  it("turning it off drops the readings and the line at once, and asks nothing after", async () => {
    backend.memory = reads(["Europe/Paris", M], ["Europe/Paris", 20 * M]);
    await mount();
    expect(line()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "location off" }));
    expect(line()).toBeNull();
    await settle();
    expect(ipc.setTravelLocation).toHaveBeenCalledWith(false);
    const before = backend.reasons.length;
    await later(LOCATION_LAUNCH_MS + 2 * M);
    fireEvent.focus(window);
    await settle();
    expect(backend.reasons.length).toBe(before);
    expect(line()).toBeNull();
  });

  it("asks nothing while turning off is being written", async () => {
    let write: (on: boolean) => void = () => {};
    await mount();
    await later(LOCATION_LAUNCH_MS);
    const before = backend.reasons.length;
    ipc.setTravelLocation.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          write = (on) => {
            backend.optIn = on;
            resolve(on);
          };
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "location off" }));
    await later(3 * M);
    fireEvent.focus(window);
    await settle();
    expect(backend.reasons.length).toBe(before);
    await act(async () => write(false));
    await settle();
    expect(text("opted-in")).toBe("false");
  });

  it("a switch that fails brings the readings and the opt-in back, and says it failed", async () => {
    backend.memory = reads(["Europe/Paris", M], ["Europe/Paris", 20 * M]);
    await mount();
    ipc.setTravelLocation.mockRejectedValueOnce(new Error("store not open"));
    fireEvent.click(screen.getByRole("button", { name: "location off" }));
    expect(line()).toBeNull();
    await settle();
    expect(text("failed")).toBe("failed");
    expect(text("opted-in")).toBe("true");
    expect(text("location-state")).toBe("readings");
    expect(line()?.textContent).toContain("You seem to be in Paris");
  });

  it("a switch Rust wrote but reported as failed follows what is stored", async () => {
    backend.optIn = false;
    await mount();
    expect(text("opted-in")).toBe("false");
    ipc.setTravelLocation.mockImplementationOnce(async (on: boolean) => {
      backend.optIn = on;
      throw new Error("the answer was lost");
    });
    fireEvent.click(screen.getByRole("button", { name: "location on" }));
    await settle();
    expect(text("failed")).toBe("failed");
    expect(text("opted-in")).toBe("true");
    expect(backend.reasons).toContain("peek");
  });

  it("turning it on asks for a read straight away, so the system's prompt shows in Settings", async () => {
    backend.optIn = false;
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "location on" }));
    await settle();
    expect(ipc.setTravelLocation).toHaveBeenCalledWith(true);
    expect(asked()).toEqual(["launch"]);
    // The 30-second launch read isn't asked again.
    await later(LOCATION_LAUNCH_MS + M);
    expect(asked()).toEqual(["launch"]);
  });

  it("Check again starts afresh as switching on does, reads at once, and settles with the answer", async () => {
    // The last read failed: Rust holds the failure (and would wait an hour before reading again).
    backend.memory = { reads: [], status: "no_fix", checked_at: at(5 * M) };
    await mount();
    expect(text("location-status")).toBe("no_fix");
    let finish: (s: LocationState) => void = () => {};
    ipc.locationZone.mockImplementationOnce(
      (reason: LocationReason) =>
        new Promise<LocationState>((resolve) => {
          backend.reasons.push(reason);
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "check again" }));
    await settle();
    // The switch written on again, which is what makes Rust forget the failure, then the read.
    expect(ipc.setTravelLocation).toHaveBeenCalledWith(true);
    expect(asked()).toEqual(["launch"]);
    expect(text("checked")).toBe("");
    await act(async () => finish(reads(["Europe/Paris", S])));
    await settle();
    expect(text("checked")).toBe("checked");
    expect(text("location-status")).toBe("ok");
    expect(text("opted-in")).toBe("true");
    // It was the launch read: the 30-second one isn't asked again.
    await later(LOCATION_LAUNCH_MS + M);
    expect(asked()).toEqual(["launch"]);
  });

  it("Check again does nothing without the opt-in, and says so when the switch couldn't be written", async () => {
    backend.optIn = false;
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "check again" }));
    await settle();
    expect(ipc.setTravelLocation).not.toHaveBeenCalled();
    expect(asked()).toEqual([]);
    expect(text("opted-in")).toBe("false");
    cleanup();
    backend.optIn = true;
    backend.memory = { reads: [], status: "timeout", checked_at: at(5 * M) };
    await mount();
    ipc.setTravelLocation.mockRejectedValueOnce(new Error("store not open"));
    fireEvent.click(screen.getByRole("button", { name: "check again" }));
    await settle();
    expect(text("failed")).toBe("failed");
    expect(text("checked")).toBe("");
    expect(asked()).toEqual([]);
  });

  it("drops an answer that arrives after the switch was turned off", async () => {
    let finish: (s: LocationState) => void = () => {};
    await mount();
    ipc.locationZone.mockImplementationOnce(
      (reason: LocationReason) =>
        new Promise<LocationState>((resolve) => {
          backend.reasons.push(reason);
          finish = resolve;
        }),
    );
    await later(LOCATION_LAUNCH_MS);
    expect(asked()).toEqual(["launch"]);
    fireEvent.click(screen.getByRole("button", { name: "location off" }));
    await settle();
    await act(async () => finish(reads(["Europe/Paris", M], ["Europe/Paris", 20 * M])));
    await settle();
    expect(line()).toBeNull();
    // Nothing from before the switch is kept, to show in Settings or come back on opting in again.
    expect(text("location-state")).toBe("none");
  });
});
