// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > General > Time zone reads Auto or Manual from the STORED mode (#1172). It used to guess
// by comparing the saved zone with the computer's, so after a trip the stale zone read as Manual and
// Bobby couldn't tell which zone PM was in. Also pinned: the upgrade's one-time "It was set to …"
// line (kept until it has been on screen, with a button to keep the old zone), a zone Auto couldn't
// follow, and that Auto never stores a guessed "UTC" when the webview can't name its zone (R6).

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ZoneNotice } from "../../lib/timeZoneMode";
import type { LocationFault, LocationState, TimeZoneSetting } from "../../lib/types";
import { formatClock } from "../../lib/format";

const h = vi.hoisted(() => ({
  stored: { zone: "", mode: null } as TimeZoneSetting,
  device: "Europe/Paris" as string | null,
  order: [] as string[],
  // What the shared time context would say (both null: rendered outside it): its notice, and the
  // zone PM's "today" follows now, which its reconcile can move after Settings has read its own.
  notice: null as ZoneNotice | null,
  userZone: null as string | null,
  // The same, as stored: "" where the context's `timeZone` fell back to this computer's.
  storedZone: "" as string,
  // A zone the backend refuses, as `set_time_zone` does one chrono-tz doesn't know.
  refuses: null as string | null,
  // The travel check's location, as the context holds it (null: an older context without it).
  travel: null as null | { optedIn: boolean | null; state: LocationState | null },
}));
const setTravelLocationOn = vi.fn(async (on: boolean) => on);
const checkTravelLocationAgain = vi.fn(async () => {});
const getTimeZoneSetting = vi.fn(async () => ({ ...h.stored }));
const setTimeZone = vi.fn(async (zone: string) => {
  if (zone === h.refuses) throw new Error(`unrecognised time zone: ${zone}`);
  h.order.push(`zone:${zone}`);
});
const setTimeZoneMode = vi.fn(async (mode: string) => {
  h.order.push(`mode:${mode}`);
});

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTimeZoneSetting: () => getTimeZoneSetting(),
  setTimeZone: (z: string) => setTimeZone(z),
  setTimeZoneMode: (m: string) => setTimeZoneMode(m),
  vaultStatus: () => Promise.resolve({ vault_id: "vault-a" }),
  getPref: () => Promise.resolve(null),
  setPref: () => Promise.resolve(),
  setBriefingWindowVisible: () => Promise.resolve(),
  modsDisclaimerState: () => Promise.resolve({ accepted: false, problem: null }),
  onModsChanged: () => Promise.resolve(() => {}),
}));
vi.mock("./TrayIconRow", () => ({ TrayIconRow: () => null }));
vi.mock("./OpenAnywhereSettings", () => ({ OpenAnywhereSettings: () => null }));
vi.mock("../../theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // This computer's zone, as the webview reports it; `null` is a webview that can't name one.
  deviceTimeZoneOrNull: () => h.device,
  useDeviceZone: () => h.device,
  useOptionalUserTime: () =>
    h.travel
      ? {
          notice: h.notice,
          timeZone: h.userZone ?? "",
          storedZone: h.storedZone,
          travelLocation: h.travel,
          setTravelLocationOn: (on: boolean) => setTravelLocationOn(on),
          checkTravelLocationAgain: () => checkTravelLocationAgain(),
        }
      : h.notice || h.userZone
        ? { notice: h.notice, timeZone: h.userZone ?? "", storedZone: h.storedZone }
        : null,
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    setSystem: () => {},
    mode: "dark",
    modePref: "dark",
    setModePref: () => {},
    modeSource: "pref",
    modeCoords: null,
    modeNextChange: null,
    autoLocation: true,
    setAutoLocation: () => {},
    depth: "standard",
    setDepth: () => {},
    accent: "ink",
    setAccent: () => {},
    fontScale: 1,
    setFontScale: () => {},
    modelsVisible: true,
    setModelsVisible: () => {},
    appearanceIsDefault: true,
    resetAppearance: () => {},
  }),
}));

import { Modal } from "../ui";
import { GeneralSettings } from "./GeneralSettings";

const WAS_KEY = "pm.timeZone.was";

async function general() {
  render(<GeneralSettings onRunSetup={() => {}} />);
  await act(async () => {});
  return within(document.getElementById("sec-general-timezone")!);
}

const pressed = (s: ReturnType<typeof within>, name: string) =>
  s.getByRole("button", { name }).getAttribute("aria-pressed");

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  h.stored = { zone: "", mode: null };
  h.device = "Europe/Paris";
  h.order = [];
  h.notice = null;
  h.userZone = null;
  h.storedZone = "";
  h.refuses = null;
  h.travel = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Auto and Manual come from the stored mode", () => {
  it("Auto with a zone left over from a trip still reads Auto, following this computer", async () => {
    h.stored = { zone: "Asia/Shanghai", mode: "auto" };
    const s = await general();
    expect(pressed(s, "Auto")).toBe("true");
    expect(pressed(s, "Manual")).toBe("false");
    expect(s.getByTestId("tz-readout").textContent).toBe("Following this computer: Europe/Paris");
    expect(s.queryByTestId("tz-zone-name")).toBeNull();
    expect(s.queryByRole("button", { name: "Change time zone" })).toBeNull();
  });

  it("Manual reads Manual, even in this computer's own zone, with the chosen zone", async () => {
    h.stored = { zone: "Europe/Paris", mode: "manual" };
    const s = await general();
    expect(pressed(s, "Manual")).toBe("true");
    expect(s.getByTestId("tz-readout").textContent).toBe("Selected: Europe/Paris");
    // The zone in force reads by its readable name, not the raw id, and the list stays shut.
    expect(s.getByTestId("tz-zone-name").textContent).toBe("Europe / France / Paris");
    expect(s.queryByLabelText("Filter timezones")).toBeNull();
  });

  it("a store that never recorded a mode reads Auto", async () => {
    h.stored = { zone: "Europe/London", mode: null };
    const s = await general();
    expect(pressed(s, "Auto")).toBe("true");
  });
});

describe("changing it", () => {
  it("Auto stores the mode and tells the main window, whose reconcile follows this computer", async () => {
    h.stored = { zone: "Europe/London", mode: "manual" };
    const changed = vi.fn();
    window.addEventListener("pm:settings-changed", changed);
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Auto" }));
    await act(async () => {});
    window.removeEventListener("pm:settings-changed", changed);
    expect(h.order).toEqual(["mode:auto"]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(s.getByTestId("tz-readout").textContent).toBe("Following this computer: Europe/Paris");
  });

  it("Auto shows no raw error for a zone the backend can't use: the notice says it (verify N3)", async () => {
    h.stored = { zone: "Europe/London", mode: "manual" };
    h.refuses = "Europe/Paris";
    h.notice = { kind: "refused", zone: "Europe/Paris", saved: "Europe/London" };
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Auto" }));
    await act(async () => {});
    expect(setTimeZone).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("unrecognised time zone");
    expect(s.getByTestId("tz-refused").textContent).toContain("a time zone PM doesn’t know yet");
  });

  it("Auto stores no UTC a webview may only have fallen back to (verify V3)", async () => {
    h.stored = { zone: "Europe/London", mode: "manual" };
    h.device = "UTC";
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Auto" }));
    await act(async () => {});
    expect(h.order).toEqual(["mode:auto"]);
    expect(setTimeZone).not.toHaveBeenCalled();
  });

  it("Auto stores no guessed UTC when the webview can't name this computer's zone", async () => {
    h.stored = { zone: "Europe/London", mode: "manual" };
    h.device = null;
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Auto" }));
    await act(async () => {});
    expect(h.order).toEqual(["mode:auto"]);
    expect(setTimeZone).not.toHaveBeenCalled();
    expect(s.getByTestId("tz-readout").textContent).toBe(
      "Following this computer, once it reports a time zone.",
    );
  });

  it("Manual keeps the zone in force, and picking one stores it", async () => {
    h.stored = { zone: "Europe/Paris", mode: "auto" };
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Manual" }));
    await act(async () => {});
    expect(h.order).toEqual(["mode:manual", "zone:Europe/Paris"]);
    fireEvent.click(s.getByRole("button", { name: "Change time zone" }));
    fireEvent.change(s.getByLabelText("Filter timezones"), { target: { value: "tokyo" } });
    fireEvent.click(s.getByTitle("Asia/Tokyo"));
    await act(async () => {});
    expect(h.order.slice(2)).toEqual(["mode:manual", "zone:Asia/Tokyo"]);
    expect(s.getByTestId("tz-readout").textContent).toBe("Selected: Asia/Tokyo");
  });

  it("Manual's zone is searched, not scrolled: 'shang' offers Asia/Shanghai and picking it stores it", async () => {
    h.stored = { zone: "Europe/Paris", mode: "manual" };
    const s = await general();
    expect(s.queryByLabelText("Filter timezones")).toBeNull();
    fireEvent.click(s.getByRole("button", { name: "Change time zone" }));
    const filter = s.getByLabelText<HTMLInputElement>("Filter timezones");
    // The search box takes focus at once, so the list is usable from the keyboard.
    expect(document.activeElement).toBe(filter);
    fireEvent.change(filter, { target: { value: "shang" } });
    fireEvent.click(s.getByTitle("Asia/Shanghai"));
    await act(async () => {});
    // Same mode and zone id as the old list stored.
    expect(h.order).toEqual(["mode:manual", "zone:Asia/Shanghai"]);
    expect(s.getByTestId("tz-readout").textContent).toBe("Selected: Asia/Shanghai");
    expect(s.getByTestId("tz-zone-name").textContent).toBe("Asia / China / Shanghai");
    // The list closes once a zone is picked.
    expect(s.queryByLabelText("Filter timezones")).toBeNull();
  });

  it("Escape closes the zone list and keeps the zone, returning focus to Change", async () => {
    h.stored = { zone: "Europe/Paris", mode: "manual" };
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Change time zone" }));
    fireEvent.keyDown(s.getByLabelText("Filter timezones"), { key: "Escape" });
    expect(s.queryByLabelText("Filter timezones")).toBeNull();
    expect(document.activeElement).toBe(s.getByRole("button", { name: "Change time zone" }));
    expect(h.order).toEqual([]);
    expect(s.getByTestId("tz-zone-name").textContent).toBe("Europe / France / Paris");
  });

  it("Escape in the zone list does not close the Settings dialog around it", async () => {
    h.stored = { zone: "Europe/Paris", mode: "manual" };
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} label="Settings">
        <GeneralSettings onRunSetup={() => {}} />
      </Modal>,
    );
    await act(async () => {});
    const s = within(document.getElementById("sec-general-timezone")!);
    fireEvent.click(s.getByRole("button", { name: "Change time zone" }));
    fireEvent.keyDown(s.getByLabelText("Filter timezones"), { key: "Escape" });
    expect(s.queryByLabelText("Filter timezones")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    // With the list shut, the same key reaches the dialog and closes it.
    fireEvent.keyDown(s.getByRole("button", { name: "Change time zone" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a stored zone this webview doesn't know still reads, and the list still replaces it", async () => {
    h.stored = { zone: "Not/AZone", mode: "manual" };
    const s = await general();
    expect(s.getByTestId("tz-zone-name").textContent).not.toBe("");
    expect(s.getByTestId("tz-zone-name").getAttribute("title")).toBe("Not/AZone");
    fireEvent.click(s.getByRole("button", { name: "Change time zone" }));
    fireEvent.change(s.getByLabelText("Filter timezones"), { target: { value: "tokyo" } });
    fireEvent.click(s.getByTitle("Asia/Tokyo"));
    await act(async () => {});
    expect(h.order).toEqual(["mode:manual", "zone:Asia/Tokyo"]);
  });

  it("choosing Auto while the zone list is open closes it and stores no zone", async () => {
    h.stored = { zone: "Europe/Paris", mode: "manual" };
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Change time zone" }));
    expect(s.getByLabelText("Filter timezones")).toBeTruthy();
    fireEvent.click(s.getByRole("button", { name: "Auto" }));
    await act(async () => {});
    expect(s.queryByLabelText("Filter timezones")).toBeNull();
    expect(h.order).toEqual(["mode:auto"]);
  });

  it("Manual starts from the zone in force now, after the main window followed a trip (verify N4)", async () => {
    // Settings read London for itself; the shared context has since read the zone the reconcile
    // followed the computer to.
    h.stored = { zone: "Europe/London", mode: "auto" };
    h.userZone = "Europe/Paris";
    h.storedZone = "Europe/Paris";
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Manual" }));
    await act(async () => {});
    expect(h.order).toEqual(["mode:manual", "zone:Europe/Paris"]);
    expect(s.getByTestId("tz-readout").textContent).toBe("Selected: Europe/Paris");
  });
});

describe("Auto holds back a webview's UTC until the OS agrees", () => {
  const WAITING = "Following this computer, once it reports a time zone.";

  it("doesn't say PM follows UTC while PM's zone is still another (verify m2)", async () => {
    for (const device of ["UTC", "Etc/UTC", "GMT", "Etc/Unknown"]) {
      cleanup();
      h.stored = { zone: "Europe/Paris", mode: "auto" };
      h.device = device;
      const s = await general();
      expect(s.getByTestId("tz-readout").textContent, device).toBe(WAITING);
    }
  });

  it("says it once PM's zone is UTC too, and never holds back another zone", async () => {
    h.stored = { zone: "Etc/UTC", mode: "auto" };
    h.device = "UTC";
    expect((await general()).getByTestId("tz-readout").textContent).toBe(
      "Following this computer: UTC",
    );
    cleanup();
    h.stored = { zone: "Europe/London", mode: "auto" };
    h.device = "Europe/Paris";
    expect((await general()).getByTestId("tz-readout").textContent).toBe(
      "Following this computer: Europe/Paris",
    );
  });

  it("Manual starts from the stored zone, not the UTC the context falls back to (nit a)", async () => {
    // No zone stored, and a webview that can't name one: the context says "UTC" for `timeZone`.
    h.stored = { zone: "", mode: null };
    h.device = null;
    h.userZone = "UTC";
    h.storedZone = "";
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Manual" }));
    await act(async () => {});
    expect(h.order).toEqual(["mode:manual", "zone:"]);
  });
});

describe("a zone Auto couldn't follow", () => {
  it("is said under the readout, which would otherwise claim PM follows it (review m4)", async () => {
    h.stored = { zone: "Europe/London", mode: "auto" };
    h.notice = { kind: "refused", zone: "Europe/Paris", saved: "Europe/London" };
    const s = await general();
    expect(s.getByTestId("tz-refused").textContent).toContain(
      "a time zone PM doesn’t know yet, so PM’s “today” and due dates still follow Europe/London.",
    );
  });

  it("isn't said on Manual, or for the Calendar's other notices", async () => {
    h.stored = { zone: "Europe/London", mode: "manual" };
    h.notice = { kind: "refused", zone: "Europe/Paris", saved: "Europe/London" };
    expect((await general()).queryByTestId("tz-refused")).toBeNull();
    cleanup();
    h.stored = { zone: "Europe/London", mode: "auto" };
    h.notice = { kind: "restart", os: "Asia/Tokyo" };
    expect((await general()).queryByTestId("tz-refused")).toBeNull();
  });
});

describe("the one-time line after the upgrade switched the zone", () => {
  it("says what the zone was, once: shown, then forgotten", async () => {
    h.stored = { zone: "Europe/Paris", mode: "auto" };
    localStorage.setItem(WAS_KEY, "Asia/Shanghai");
    const s = await general();
    expect(s.getByTestId("tz-was").textContent).toContain(
      "PM now follows this computer’s time zone. It was set to Asia/Shanghai.",
    );
    // jsdom has no IntersectionObserver, so the line counts as seen at once: the next visit to
    // Settings doesn't repeat it.
    expect(localStorage.getItem(WAS_KEY)).toBeNull();
    cleanup();
    const again = await general();
    expect(again.queryByTestId("tz-was")).toBeNull();
  });

  it("is kept until the line has been on screen (review m2)", async () => {
    // General opens at its top; the time zone is further down, out of sight.
    let report: (visible: boolean) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
          report = (visible) => cb([{ isIntersecting: visible }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    h.stored = { zone: "Europe/Paris", mode: "auto" };
    localStorage.setItem(WAS_KEY, "Asia/Shanghai");
    const s = await general();
    act(() => report(false));
    expect(localStorage.getItem(WAS_KEY)).toBe("Asia/Shanghai");
    // Scrolled to: forgotten, though still on screen for this visit.
    act(() => report(true));
    expect(localStorage.getItem(WAS_KEY)).toBeNull();
    expect(s.getByTestId("tz-was")).toBeTruthy();
  });

  it("offers to keep the old zone, which stores Manual with it (review m2)", async () => {
    h.stored = { zone: "Europe/Paris", mode: "auto" };
    localStorage.setItem(WAS_KEY, "Asia/Shanghai");
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Keep Asia/Shanghai" }));
    await act(async () => {});
    expect(h.order).toEqual(["mode:manual", "zone:Asia/Shanghai"]);
    expect(pressed(s, "Manual")).toBe("true");
    expect(s.getByTestId("tz-readout").textContent).toBe("Selected: Asia/Shanghai");
    expect(s.queryByTestId("tz-was")).toBeNull();
  });

  it("goes as soon as the control changes", async () => {
    h.stored = { zone: "Europe/Paris", mode: "auto" };
    localStorage.setItem(WAS_KEY, "Asia/Shanghai");
    const s = await general();
    fireEvent.click(s.getByRole("button", { name: "Manual" }));
    await act(async () => {});
    expect(s.queryByTestId("tz-was")).toBeNull();
  });

  it("isn't there when nothing was switched", async () => {
    h.stored = { zone: "Europe/Paris", mode: "auto" };
    const s = await general();
    expect(s.queryByTestId("tz-was")).toBeNull();
  });
});

// The travel check's location switch (spec 4.3): one switch, its state line kept in view (status is
// never folded), what it does in the section's folded info. "Today" is the machine's own day, so the
// clock is faked at a local noon.
describe("the location switch", () => {
  const LABEL = "Notice when this computer’s time zone is wrong for where I am";
  const noon = new Date(2026, 10, 30, 12, 0);
  const at = (d: Date, zones = ["Europe/Paris"], status: LocationState["status"] = "ok") => ({
    optedIn: true,
    state: { reads: [{ zones, at: d.toISOString() }], status, checked_at: d.toISOString() },
  });
  const line = (s: ReturnType<typeof within>) => s.queryByTestId("tz-location-status");
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(noon);
  });
  afterEach(() => vi.useRealTimers());

  it("is off with no state line, and turning it on goes to the context's switch", async () => {
    h.travel = { optedIn: false, state: null };
    const s = await general();
    const toggle = s.getByRole("switch", { name: LABEL });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(line(s)).toBeNull();
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(setTravelLocationOn).toHaveBeenCalledWith(true);
  });

  it("says nothing when off, even with a reading left over", async () => {
    h.travel = { ...at(noon), optedIn: false };
    const s = await general();
    expect(line(s)).toBeNull();
  });

  it("says not checked yet before the first answer", async () => {
    h.travel = { optedIn: true, state: { reads: [], status: "ok", checked_at: null } };
    const s = await general();
    expect(s.getByRole("switch", { name: LABEL }).getAttribute("aria-checked")).toBe("true");
    expect(line(s)?.textContent).toBe("Not checked yet");
  });

  it("names the city and the time, with the date when it wasn't today", async () => {
    const earlier = new Date(2026, 10, 30, 11, 5);
    h.travel = at(earlier);
    let s = await general();
    expect(line(s)?.textContent).toBe(`Last checked ${formatClock(earlier)}: Paris`);
    cleanup();
    const yesterday = new Date(2026, 10, 29, 18, 40);
    h.travel = at(yesterday);
    s = await general();
    expect(line(s)?.textContent).toBe(`Last checked 29-11-2026 ${formatClock(yesterday)}: Paris`);
  });

  it("says near a time zone border for a read with two clocks", async () => {
    const earlier = new Date(2026, 10, 30, 11, 5);
    h.travel = at(earlier, ["Europe/Paris", "Europe/London"]);
    const s = await general();
    expect(line(s)?.textContent).toBe(
      `Last checked ${formatClock(earlier)}: near a time zone border`,
    );
  });

  it("says each fault in plain words", async () => {
    const faults: [LocationFault, string][] = [
      ["off", "Location is off for PM in your system"],
      ["denied", "Your system has no location service PM may use"],
      ["unavailable", "Not available on this system yet"],
      ["not_installed", "Location needs the installed PM, not the AppImage or a development build"],
      ["timeout", "Your system’s location service didn’t answer"],
      [
        "no_fix",
        "Your system couldn’t tell where this computer is. It may not know the Wi-Fi networks around you",
      ],
      ["too_coarse", "Your system only found the rough area, too wide to tell a time zone by"],
    ];
    for (const [fault, words] of faults) {
      h.travel = at(noon, ["Europe/Paris"], fault);
      const s = await general();
      expect(line(s)?.textContent, fault).toBe(words);
      cleanup();
    }
  });

  it("offers Check again after a failure, says Checking… until the read answers, and can't be pressed twice", async () => {
    h.travel = at(noon, ["Europe/Paris"], "no_fix");
    let answer: () => void = () => {};
    checkTravelLocationAgain.mockImplementationOnce(
      () => new Promise<void>((resolve) => (answer = resolve)),
    );
    const s = await general();
    const again = s.getByRole("button", { name: "Check again" });
    // Described by the line it acts on, and not part of that line (the switch's description).
    expect(again.getAttribute("aria-describedby")).toBe(line(s)?.id);
    expect(line(s)?.textContent).not.toContain("Check again");
    await act(async () => {
      fireEvent.click(again);
    });
    expect(checkTravelLocationAgain).toHaveBeenCalledTimes(1);
    expect(line(s)?.textContent).toBe("Checking…");
    // Still focusable (a disabled button would drop keyboard focus), but inert, and the line is a
    // live region so the screen reader hears "Checking…" and then the answer.
    const busy = s.getByRole("button", { name: "Check again" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    expect(line(s)?.getAttribute("role")).toBe("status");
    fireEvent.click(s.getByRole("button", { name: "Check again" }));
    expect(checkTravelLocationAgain).toHaveBeenCalledTimes(1);
    // The read answers: the line is what the context now holds, and the button is free again.
    await act(async () => answer());
    expect(line(s)?.textContent).toBe(
      "Your system couldn’t tell where this computer is. It may not know the Wi-Fi networks around you",
    );
    expect(s.getByRole("button", { name: "Check again" }).hasAttribute("aria-disabled")).toBe(
      false,
    );
  });

  it("offers no Check again when the last check worked, before any, or where no reader exists", async () => {
    for (const travel of [
      at(noon),
      { optedIn: true, state: { reads: [], status: "ok" as const, checked_at: null } },
      at(noon, ["Europe/Paris"], "unavailable"),
      at(noon, ["Europe/Paris"], "not_installed"),
      { ...at(noon, ["Europe/Paris"], "timeout"), optedIn: false },
    ]) {
      h.travel = travel;
      const s = await general();
      expect(s.queryByRole("button", { name: "Check again" })).toBeNull();
      cleanup();
    }
  });

  it("says so, briefly, when Check again couldn't start", async () => {
    h.travel = at(noon, ["Europe/Paris"], "timeout");
    checkTravelLocationAgain.mockRejectedValueOnce(new Error("store not open"));
    const s = await general();
    await act(async () => {
      fireEvent.click(s.getByRole("button", { name: "Check again" }));
    });
    expect(s.getByTestId("tz-location-error").textContent).toBe(
      "PM couldn’t check just now. Try again in a moment.",
    );
    expect(line(s)?.textContent).toBe("Your system’s location service didn’t answer");
  });

  it("puts what it does in its own folded info under the switch, not in the state line", async () => {
    h.travel = at(new Date(2026, 10, 30, 11, 5));
    const s = await general();
    const prose = s.getByText(/The position is never saved or sent anywhere by PM\./);
    // Folded: the collapsed body is `inert`, under its own plainly named fold.
    expect(prose.closest("[inert]")).not.toBeNull();
    expect(s.getByRole("button", { name: /What the location check does/ })).toBeTruthy();
    expect(line(s)?.textContent).not.toContain("position");
  });

  it("is shown but can't be used while the opt-in is unknown (a vault still locked)", async () => {
    h.travel = { optedIn: null, state: null };
    const s = await general();
    const toggle = s.getByRole("switch", { name: LABEL });
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(line(s)).toBeNull();
  });

  it("says so, briefly, when the switch couldn't be changed", async () => {
    h.travel = { optedIn: false, state: null };
    setTravelLocationOn.mockRejectedValueOnce(new Error("store not open"));
    const s = await general();
    await act(async () => {
      fireEvent.click(s.getByRole("switch", { name: LABEL }));
    });
    expect(s.getByTestId("tz-location-error").textContent).toBe(
      "PM couldn’t change this just now. Try again in a moment.",
    );
  });

  it("says at sea for a fix with only a nautical zone", async () => {
    const earlier = new Date(2026, 10, 30, 11, 5);
    h.travel = at(earlier, ["Etc/GMT+3"]);
    const s = await general();
    expect(line(s)?.textContent).toBe(`Last checked ${formatClock(earlier)}: at sea`);
  });
});
