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
import type { TimeZoneSetting } from "../../lib/types";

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
}));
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
vi.mock("../../theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // This computer's zone, as the webview reports it; `null` is a webview that can't name one.
  deviceTimeZoneOrNull: () => h.device,
  useDeviceZone: () => h.device,
  useOptionalUserTime: () =>
    h.notice || h.userZone
      ? { notice: h.notice, timeZone: h.userZone ?? "", storedZone: h.storedZone }
      : null,
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "slate",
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
    accent: "mono",
    setAccent: () => {},
    fontScale: 1,
    setFontScale: () => {},
    modelsVisible: true,
    setModelsVisible: () => {},
    appearanceIsDefault: true,
    resetAppearance: () => {},
  }),
}));

import { GeneralSettings } from "./GeneralSettings";

const WAS_KEY = "pm.timeZone.was";

async function general() {
  render(<GeneralSettings />);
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
    expect(s.queryByRole("combobox")).toBeNull();
  });

  it("Manual reads Manual, even in this computer's own zone, with the chosen zone", async () => {
    h.stored = { zone: "Europe/Paris", mode: "manual" };
    const s = await general();
    expect(pressed(s, "Manual")).toBe("true");
    expect(s.getByTestId("tz-readout").textContent).toBe("Selected: Europe/Paris");
    expect((s.getByRole("combobox") as HTMLSelectElement).value).toBe("Europe/Paris");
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
    fireEvent.change(s.getByRole("combobox"), { target: { value: "Asia/Tokyo" } });
    await act(async () => {});
    expect(h.order.slice(2)).toEqual(["mode:manual", "zone:Asia/Tokyo"]);
    expect(s.getByTestId("tz-readout").textContent).toBe("Selected: Asia/Tokyo");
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
    // General opens on Appearance; the time zone is further down, out of sight.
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
