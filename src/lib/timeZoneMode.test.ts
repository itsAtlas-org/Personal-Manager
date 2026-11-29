// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which zone PM's "today" follows (#1172). The rules pinned here are the ones whose failure is
// silent: Auto not following the computer after a trip (the bug Bobby hit in Europe), Manual being
// overwritten, a guessed "UTC" stored when the webview can't name its zone (plan rule R6), and the
// upgrade's one-time switch. Every comparison takes a fixed instant, so nothing depends on today's
// date or the machine's zone.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearZoneWas,
  followWaiting,
  isUtcName,
  mayFollow,
  mismatchKey,
  readMismatchDismissed,
  readZoneWas,
  reconcileZone,
  restartNeeded,
  sameDateHere,
  sameNotice,
  UTC_NAMES,
  writeMismatchDismissed,
  writeZoneWas,
  zoneNotice,
  zoneNoticeText,
  zoneWasAfterFollow,
  zoneWasText,
  type ZoneNotice,
} from "./timeZoneMode";
import type { TravelFinding } from "./travelCheck";
import { zonesAgree } from "./wallTime";

// A winter instant, so Paris and London are an hour apart and neither is mid-change.
const AT = new Date("2026-01-15T12:00:00Z");

describe("reconcileZone", () => {
  it("Auto with the computer in another zone follows the computer's zone", () => {
    expect(
      reconcileZone({ mode: "auto", saved: "Europe/London", device: "Europe/Paris" }, AT),
    ).toEqual({ follow: "Europe/Paris", mismatch: false });
  });

  it("Auto already in the computer's zone writes nothing", () => {
    expect(
      reconcileZone({ mode: "auto", saved: "Europe/Paris", device: "Europe/Paris" }, AT),
    ).toEqual({ follow: null, mismatch: false });
  });

  it("Manual in another zone is never written and is a mismatch", () => {
    expect(
      reconcileZone({ mode: "manual", saved: "Europe/London", device: "Europe/Paris" }, AT),
    ).toEqual({ follow: null, mismatch: true });
  });

  it("Manual on the same clocks under another name is not a mismatch", () => {
    // Two names for one place, and two neighbours on one time: nothing a clock shows differs.
    for (const [saved, device] of [
      ["Asia/Calcutta", "Asia/Kolkata"],
      ["Europe/Berlin", "Europe/Paris"],
      ["Europe/Paris", "Europe/Paris"],
    ]) {
      expect(reconcileZone({ mode: "manual", saved, device }, AT).mismatch, saved).toBe(false);
    }
  });

  it("never writes when the webview can't name this computer's zone (no guessed UTC)", () => {
    for (const mode of ["auto", "manual", null] as const) {
      const plan = reconcileZone({ mode, saved: "Asia/Shanghai", device: null }, AT);
      expect(plan, String(mode)).toEqual({ follow: null, mismatch: false });
    }
    // A fresh store with nothing saved either: still nothing, rather than "UTC".
    expect(reconcileZone({ mode: null, saved: "", device: null }, AT).follow).toBeNull();
  });

  it("an upgrade with no mode stored follows the computer, even already in its zone", () => {
    // In its zone too, so the backend records Auto.
    for (const saved of ["Asia/Shanghai", "Europe/Paris", ""]) {
      expect(reconcileZone({ mode: null, saved, device: "Europe/Paris" }, AT), saved).toEqual({
        follow: "Europe/Paris",
        mismatch: false,
      });
    }
  });
});

describe("zoneWasAfterFollow (the zone Settings names once)", () => {
  it("names the zone an upgrade replaced", () => {
    expect(zoneWasAfterFollow({ zone: "Asia/Shanghai", mode: null }, "Europe/Paris")).toBe(
      "Asia/Shanghai",
    );
  });

  it("names nothing for a trip on Auto, a fresh store, Manual or the same zone", () => {
    expect(zoneWasAfterFollow({ zone: "Asia/Shanghai", mode: "auto" }, "Europe/Paris")).toBeNull();
    expect(zoneWasAfterFollow({ zone: "", mode: null }, "Europe/Paris")).toBeNull();
    // Manual: the backend wrote nothing and said so.
    expect(zoneWasAfterFollow(null, "Europe/Paris")).toBeNull();
    expect(zoneWasAfterFollow({ zone: "Europe/Paris", mode: null }, "Europe/Paris")).toBeNull();
  });

  it("names nothing when the old zone was the same place under another name (review n5)", () => {
    expect(zoneWasAfterFollow({ zone: "Asia/Calcutta", mode: null }, "Asia/Kolkata")).toBeNull();
    expect(zoneWasAfterFollow({ zone: "Etc/UTC", mode: null }, "UTC")).toBeNull();
  });

  it("names a neighbour on the same time: it was another place (verify V1)", () => {
    expect(zoneWasAfterFollow({ zone: "Europe/Berlin", mode: null }, "Europe/Paris")).toBe(
      "Europe/Berlin",
    );
  });
});

describe("mayFollow (Auto and a webview that says UTC, verify V3)", () => {
  it("follows any zone but UTC at once, whatever the OS has said", () => {
    for (const os of [undefined, null, "Europe/Paris"]) {
      expect(mayFollow("Europe/Paris", os, AT), String(os)).toBe(true);
      expect(mayFollow("Africa/Abidjan", os, AT), String(os)).toBe(true);
    }
  });

  it("waits for the OS before following UTC, under any name, which a webview also says when it can't tell", () => {
    for (const device of ["UTC", "Etc/UTC", "Etc/GMT"]) {
      // Not asked yet, or the OS can't name a zone: nothing is written.
      expect(mayFollow(device, undefined, AT), device).toBe(false);
      expect(mayFollow(device, null, AT), device).toBe(false);
      // The OS is somewhere else: the webview fell back, so nothing is written.
      expect(mayFollow(device, "Europe/Paris", AT), device).toBe(false);
      // London matches UTC in January but not all summer.
      expect(mayFollow(device, "Europe/London", AT), device).toBe(false);
      // The OS says a zone with UTC's clocks: the computer really is on UTC.
      expect(mayFollow(device, "Etc/UTC", AT), device).toBe(true);
      expect(mayFollow(device, "Africa/Abidjan", AT), device).toBe(true);
    }
  });

  it("never follows Etc/Unknown, ICU's word for a zone it couldn't tell", () => {
    expect(mayFollow("Etc/Unknown", "Etc/UTC", AT)).toBe(false);
    expect(mayFollow("Etc/Unknown", undefined, AT)).toBe(false);
  });
});

describe("zonesAgree", () => {
  it("compares clocks, not names, across the year", () => {
    expect(zonesAgree("Europe/London", "Europe/London", AT)).toBe(true);
    expect(zonesAgree("Asia/Calcutta", "Asia/Kolkata", AT)).toBe(true);
    expect(zonesAgree("Europe/London", "Europe/Paris", AT)).toBe(false);
    // The same offset in January, an hour apart all summer.
    expect(zonesAgree("Europe/London", "Africa/Abidjan", AT)).toBe(false);
  });

  it("says nothing for a zone the webview doesn't know", () => {
    expect(zonesAgree("Europe/London", "Mars/Olympus_Mons", AT)).toBeNull();
  });
});

describe("restartNeeded", () => {
  const os = (now: string, atLaunch: string, webview: string | null) => ({
    now,
    atLaunch,
    webview,
  });

  it("is true when the OS changed zone since launch and the webview didn't follow", () => {
    expect(restartNeeded(os("Asia/Tokyo", "Europe/Paris", "Europe/Paris"), AT)).toBe(true);
  });

  it("is false when the webview followed the change, under any name", () => {
    expect(restartNeeded(os("Asia/Tokyo", "Europe/Paris", "Asia/Tokyo"), AT)).toBe(false);
    // Linux and the webview can name one place differently.
    expect(restartNeeded(os("Asia/Calcutta", "Europe/Paris", "Asia/Kolkata"), AT)).toBe(false);
  });

  it("is false when the OS and the webview disagreed from launch, with no change since (review m3)", () => {
    // A stale /etc/timezone, or a webview fallen back to UTC: a restart wouldn't change either.
    expect(restartNeeded(os("Europe/London", "Europe/London", "Europe/Paris"), AT)).toBe(false);
    expect(restartNeeded(os("Europe/Paris", "Europe/Paris", "UTC"), AT)).toBe(false);
  });

  it("is false when a zone can't be read or named", () => {
    expect(restartNeeded(null, AT)).toBe(false);
    expect(restartNeeded(os("Asia/Tokyo", "Europe/Paris", null), AT)).toBe(false);
    expect(restartNeeded(os("Mars/Olympus_Mons", "Europe/Paris", "Europe/Paris"), AT)).toBe(false);
  });
});

describe("zoneNotice", () => {
  const manual = { mode: "manual", saved: "Europe/London", device: "Europe/Paris" } as const;

  it("asks for a restart first, then names which zone follows what", () => {
    const restart = zoneNotice(
      {
        ...manual,
        os: { now: "Asia/Tokyo", atLaunch: "Europe/Paris", webview: "Europe/Paris" },
        refused: null,
      },
      AT,
    );
    expect(restart).toEqual({ kind: "restart", os: "Asia/Tokyo" });
    expect(zoneNoticeText(restart!)).toBe(
      "This computer is now on Asia/Tokyo. Restart PM to follow your computer’s new time zone.",
    );

    const mismatch = zoneNotice({ ...manual, os: null, refused: null }, AT);
    expect(mismatch).toEqual({ kind: "mismatch", saved: "Europe/London", device: "Europe/Paris" });
    expect(zoneNoticeText(mismatch!)).toBe(
      "PM’s “today” and due dates follow Europe/London, chosen in Settings; the calendar’s times follow this computer, on Europe/Paris.",
    );
  });

  it("says when Auto couldn't follow a zone PM doesn't know yet (review m4)", () => {
    const state = {
      mode: "auto",
      saved: "America/Denver",
      device: "America/Ciudad_Juarez",
      os: null,
      refused: "America/Ciudad_Juarez",
    } as const;
    const refused = zoneNotice(state, AT);
    expect(refused).toEqual({
      kind: "refused",
      zone: "America/Ciudad_Juarez",
      saved: "America/Denver",
    });
    expect(zoneNoticeText(refused!)).toBe(
      "This computer is on America/Ciudad_Juarez, a time zone PM doesn’t know yet, so PM’s “today” and due dates still follow America/Denver. The calendar’s times follow this computer.",
    );
    // With nothing stored, the backend counts days in UTC.
    expect(zoneNoticeText({ kind: "refused", zone: "X/Y", saved: "" })).toContain(
      "still follow UTC.",
    );
    // Once the computer is somewhere else, or on Manual, the refusal is old news.
    expect(zoneNotice({ ...state, device: "America/Denver" }, AT)).toBeNull();
    expect(zoneNotice({ ...state, mode: "manual", saved: "America/Ciudad_Juarez" }, AT)).toBeNull();
  });

  it("is quiet on Auto, and on Manual in the computer's own zone", () => {
    expect(
      zoneNotice(
        { mode: "auto", saved: "Europe/London", device: "Europe/Paris", os: null, refused: null },
        AT,
      ),
    ).toBeNull();
    expect(
      zoneNotice(
        {
          mode: "manual",
          saved: "Europe/Paris",
          device: "Europe/Paris",
          os: { now: "Europe/Paris", atLaunch: "Europe/Paris", webview: "Europe/Paris" },
          refused: null,
        },
        AT,
      ),
    ).toBeNull();
  });
});

describe("the travel line in zoneNotice (travel check §1.6)", () => {
  // The calendar's flight says Paris; this computer is on London.
  const paris: TravelFinding = {
    zone: "Europe/Paris",
    sources: ["flight"],
    landed: { at: "2026-01-15T09:20:00Z", day: "today", kind: "gmail" },
    legId: "gcal:me@x.com:me@x.com:f1",
  };
  const auto = {
    mode: "auto",
    saved: "Europe/London",
    device: "Europe/London",
    os: null,
    refused: null,
  } as const;

  it("warns on Auto", () => {
    expect(zoneNotice({ ...auto, travel: paris }, AT)).toEqual({
      kind: "travel",
      finding: paris,
      device: "Europe/London",
    });
  });

  it("warns on Manual too, with the saved zone on the flight's zone or elsewhere", () => {
    for (const saved of ["Europe/Paris", "Asia/Tokyo"]) {
      expect(zoneNotice({ ...auto, mode: "manual", saved, travel: paris }, AT)?.kind, saved).toBe(
        "travel",
      );
    }
  });

  it("replaces Manual's own line, which says the same with less", () => {
    const manual = { ...auto, mode: "manual", saved: "Asia/Tokyo" } as const;
    expect(zoneNotice(manual, AT)?.kind).toBe("mismatch");
    expect(zoneNotice({ ...manual, travel: paris }, AT)?.kind).toBe("travel");
  });

  it("yields to a restart and to a zone Auto couldn't follow", () => {
    expect(
      zoneNotice(
        {
          ...auto,
          os: { now: "Asia/Tokyo", atLaunch: "Europe/London", webview: "Europe/London" },
          travel: paris,
        },
        AT,
      )?.kind,
    ).toBe("restart");
    expect(zoneNotice({ ...auto, refused: "Europe/London", travel: paris }, AT)?.kind).toBe(
      "refused",
    );
  });

  it("says nothing without a zone of this computer's", () => {
    expect(zoneNotice({ ...auto, device: null, travel: paris }, AT)).toBeNull();
  });

  it("uses the travel words, and is the same notice only while every part is", () => {
    const n = zoneNotice({ ...auto, travel: paris }, AT)!;
    expect(zoneNoticeText(n, AT)).toMatch(/^Your calendar has a flight arriving in Paris/);
    expect(mismatchKey(n)).toBeNull();
    expect(sameNotice(n, { ...n, finding: { ...paris } } as ZoneNotice)).toBe(true);
    const yesterday = { ...paris, landed: { ...paris.landed!, day: "yesterday" as const } };
    expect(sameNotice(n, { ...n, finding: yesterday } as ZoneNotice)).toBe(false);
    expect(sameNotice(n, { ...n, finding: { ...paris, legId: "other" } } as ZoneNotice)).toBe(
      false,
    );
    expect(sameNotice(n, { ...n, device: "Europe/Dublin" } as ZoneNotice)).toBe(false);
    for (const [what, finding] of [
      ["sources", { ...paris, sources: ["flight", "location"] }],
      ["landed.at", { ...paris, landed: { ...paris.landed!, at: "2026-01-15T10:00:00Z" } }],
      ["landed.kind", { ...paris, landed: { ...paris.landed!, kind: "gmail_zones" } }],
      ["zone", { ...paris, zone: "Europe/Madrid" }],
    ] as const) {
      expect(sameNotice(n, { ...n, finding } as ZoneNotice), what).toBe(false);
    }
  });
});

describe("sameNotice (verify V4)", () => {
  it("is true for two notices that say the same, made apart", () => {
    const a: ZoneNotice = { kind: "mismatch", saved: "Europe/London", device: "Europe/Paris" };
    expect(sameNotice(a, { ...a })).toBe(true);
    expect(
      sameNotice({ kind: "restart", os: "Asia/Tokyo" }, { kind: "restart", os: "Asia/Tokyo" }),
    ).toBe(true);
    expect(sameNotice(null, null)).toBe(true);
  });

  it("is false when any word differs", () => {
    const a: ZoneNotice = { kind: "mismatch", saved: "Europe/London", device: "Europe/Paris" };
    expect(sameNotice(a, { ...a, device: "Europe/Rome" })).toBe(false);
    expect(sameNotice(a, { ...a, saved: "Europe/Lisbon" })).toBe(false);
    expect(sameNotice(a, { kind: "refused", zone: "Europe/Paris", saved: "Europe/London" })).toBe(
      false,
    );
    expect(sameNotice(a, null)).toBe(false);
    expect(sameNotice(null, a)).toBe(false);
  });
});

describe("putting the Manual line away (verify N8)", () => {
  beforeEach(() => localStorage.clear());
  const mismatch = (saved: string, device: string): ZoneNotice => ({
    kind: "mismatch",
    saved,
    device,
  });

  it("keys the Manual line on its two zones, and no other notice at all", () => {
    const key = mismatchKey(mismatch("Europe/London", "Europe/Paris"));
    expect(key).not.toBeNull();
    expect(mismatchKey(mismatch("Europe/London", "Europe/Paris"))).toBe(key);
    expect(mismatchKey(mismatch("Europe/London", "Asia/Tokyo"))).not.toBe(key);
    expect(mismatchKey(mismatch("Europe/Lisbon", "Europe/Paris"))).not.toBe(key);
    expect(mismatchKey({ kind: "restart", os: "Asia/Tokyo" })).toBeNull();
    expect(mismatchKey({ kind: "refused", zone: "X/Y", saved: "Europe/London" })).toBeNull();
  });

  it("remembers the line put away", () => {
    expect(readMismatchDismissed()).toBeNull();
    const key = mismatchKey(mismatch("Europe/London", "Europe/Paris"))!;
    writeMismatchDismissed(key);
    expect(readMismatchDismissed()).toBe(key);
  });
});

describe("sameDateHere (the calendar's cursor after the computer's zone changed)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const ymd = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours()];

  it("going west keeps the date on screen, where the old midnight reads as the evening before", () => {
    // Midnight on 15 January in Paris is 23:00 on the 14th in London.
    const parisMidnight = new Date("2026-01-14T23:00:00Z");
    vi.stubEnv("TZ", "Europe/London");
    expect(ymd(parisMidnight)).toEqual([2026, 1, 14, 23]);
    expect(ymd(sameDateHere(parisMidnight, "Europe/Paris"))).toEqual([2026, 1, 15, 0]);
  });

  it("going east keeps the date too, now at midnight", () => {
    const londonMidnight = new Date("2026-07-15T23:00:00Z"); // 00:00 on the 16th, BST
    vi.stubEnv("TZ", "Asia/Tokyo");
    expect(ymd(sameDateHere(londonMidnight, "Europe/London"))).toEqual([2026, 7, 16, 0]);
  });

  it("leaves the day alone when the old zone can't be read", () => {
    const d = new Date("2026-01-15T12:00:00Z");
    expect(sameDateHere(d, "Mars/Olympus_Mons")).toBe(d);
  });
});

describe("the one-time 'it was' line", () => {
  beforeEach(() => localStorage.clear());

  it("is remembered until cleared, and says what it was", () => {
    expect(readZoneWas()).toBeNull();
    writeZoneWas("Asia/Shanghai");
    expect(readZoneWas()).toBe("Asia/Shanghai");
    expect(zoneWasText("Asia/Shanghai")).toBe(
      "PM now follows this computer’s time zone. It was set to Asia/Shanghai.",
    );
    clearZoneWas();
    expect(readZoneWas()).toBeNull();
  });
});

describe("UTC's names (verify m3)", () => {
  const NAMES = [
    "Etc/UTC",
    "Etc/UCT",
    "Etc/Universal",
    "Etc/Zulu",
    "UTC",
    "UCT",
    "Universal",
    "Zulu",
    "Etc/GMT",
    "Etc/GMT+0",
    "Etc/GMT-0",
    "Etc/GMT0",
    "Etc/Greenwich",
    "GMT",
    "GMT+0",
    "GMT-0",
    "GMT0",
    "Greenwich",
  ];

  it("is exactly IANA's eighteen, case-sensitive, and nothing near them", () => {
    expect([...UTC_NAMES].sort()).toEqual([...NAMES].sort());
    for (const n of NAMES) expect(isUtcName(n), n).toBe(true);
    for (const n of [
      "utc",
      "gmt",
      "Etc/GMT+1",
      "Etc/GMT-5",
      "Europe/London",
      "Africa/Abidjan",
      "",
    ]) {
      expect(isUtcName(n), n).toBe(false);
    }
  });

  it("holds Auto back for every one of them, without asking Intl", () => {
    for (const n of NAMES) {
      expect(mayFollow(n, undefined, AT), n).toBe(false);
      expect(mayFollow(n, "Europe/Paris", AT), n).toBe(false);
      expect(mayFollow(n, "Etc/UTC", AT), n).toBe(true);
    }
  });
});

describe("followWaiting (verify m2)", () => {
  it("is true for a UTC name or Etc/Unknown while PM's zone is another", () => {
    expect(followWaiting("UTC", "Europe/Paris")).toBe(true);
    expect(followWaiting("Etc/GMT", "Europe/Paris")).toBe(true);
    expect(followWaiting("Etc/Unknown", "Europe/Paris")).toBe(true);
    expect(followWaiting("Etc/Unknown", "")).toBe(true);
  });

  it("is false once PM's zone is that UTC, for another zone and for a webview that says nothing", () => {
    expect(followWaiting("UTC", "Etc/UTC")).toBe(false);
    expect(followWaiting("UTC", "UTC")).toBe(false);
    expect(followWaiting("Europe/Paris", "Europe/London")).toBe(false);
    expect(followWaiting(null, "Europe/London")).toBe(false);
  });
});
