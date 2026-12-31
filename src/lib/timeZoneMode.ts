// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which zone PM's "today" follows, and when two parts of PM disagree about it (#1172).
//
// Two zones are in play. The webview's own (this computer's, `Intl`) draws every calendar grid, the
// now-line and new events. The STORED zone (`time_zone`, settings.rs) is what the backend counts days
// in: Focus's "today", due soon, deadlines, the briefing, chat's answers about your schedule and the
// daily spending limit. Before 3.214.0 nothing kept the stored zone up to date: Auto was never
// stored, so after a trip the stored zone stayed where it was and Settings called it Manual.
//
// Now the mode is stored, and the main window reconciles: on Auto it hands this computer's zone to
// `follow_time_zone` whenever the two differ, and the backend, under one lock, writes it unless the
// mode is Manual. Manual is never written, and the Calendar and Focus tabs say when its zone keeps
// different clocks from this computer's. An install with no mode stored is treated as Auto (decided
// 2026-11-28): if its zone differed, it is switched, and Settings says once what it was.
//
// Pure: the zones come in, the plan goes out. `useUserTime` (theme/UserTimeContext.tsx) runs it.

import { parseLocal } from "./calendar-layout";
// A cycle (travelCheck compares clocks through `clocksDiffer` here), safe because neither module
// calls the other while it loads.
import { travelNoticeText, type TravelFinding } from "./travelCheck";
import type { TimeZoneMode, TimeZoneSetting } from "./types";
import { sameZone, wallTimeOf, zonesAgree } from "./wallTime";
import { say } from "../kit/lib/words";

export interface ZoneState {
  /** The stored mode; `null` when none was ever stored (read as Auto). */
  mode: TimeZoneMode | null;
  /** The stored zone, "" when none. */
  saved: string;
  /** This computer's zone as the webview reports it, or `null` when it can't say. */
  device: string | null;
}

export interface ZonePlan {
  /** This computer's zone, to hand to `follow_time_zone`, or `null` to write nothing. */
  follow: string | null;
  /** Manual, and the chosen zone keeps different clocks from this computer's. */
  mismatch: boolean;
}

const NOTHING: ZonePlan = { follow: null, mismatch: false };

/** What the main window should do about the stored zone right now. Never writes when the webview
 *  can't name this computer's zone: Auto must never store a guessed "UTC" (plan rule R6). `at` is
 *  when the two zones' clocks are compared from (now, outside tests). */
export function reconcileZone({ mode, saved, device }: ZoneState, at: Date = new Date()): ZonePlan {
  if (mode === "manual") {
    return { ...NOTHING, mismatch: !!saved && !!device && clocksDiffer(saved, device, at) };
  }
  if (!device) return NOTHING;
  // No mode stored (an install from before 3.214.0, or a fresh one): follow even in the same zone,
  // so the backend records Auto.
  return { follow: mode === null || saved !== device ? device : null, mismatch: false };
}

/** The zone Settings should name once after `follow_time_zone` switched an install from before the
 *  mode existed: `before` is the setting that command handed back, `device` the zone it followed.
 *  Nothing for a store that already had a mode (a trip on Auto is not an upgrade), one with no zone,
 *  or the same place under another name (`sameZone`: Asia/Calcutta for Asia/Kolkata), since then PM
 *  is where it was. A neighbour on the same time (Berlin for Paris) is named: it was another place. */
export function zoneWasAfterFollow(before: TimeZoneSetting | null, device: string): string | null {
  if (!before || before.mode !== null || !before.zone) return null;
  return sameZone(before.zone, device) ? null : before.zone;
}

/** IANA's names for UTC, as a webview may report them. A fixed set, case-sensitive as IANA names are:
 *  an engine that returns the name it was given (the ECMA-402 canonical-zone change) would let
 *  `sameZone` miss "Etc/UTC" or "GMT" as UTC, so this doesn't ask `Intl`. */
export const UTC_NAMES: ReadonlySet<string> = new Set([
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
]);

/** Whether `zone` is one of IANA's names for UTC. */
export function isUtcName(zone: string): boolean {
  return UTC_NAMES.has(zone);
}

/** Whether Auto may hand this computer's zone, `device`, to `follow_time_zone`, given the operating
 *  system's latest reading of it (`os`: `undefined` until it has answered, `null` when it can't name
 *  one). A webview says UTC both on a computer really kept on UTC and when it couldn't tell, so UTC,
 *  under any name, is followed only once the operating system names a zone with UTC's clocks; Etc/
 *  Unknown (ICU's "couldn't tell") never. Any other zone is followed. */
export function mayFollow(device: string, os: string | null | undefined, at: Date): boolean {
  if (device === "Etc/Unknown") return false;
  if (!isUtcName(device)) return true;
  return !!os && zonesAgree(os, "UTC", at) === true;
}

/** Whether Auto is holding PM's zone back from this computer's, so Settings mustn't say PM follows
 *  it: `device` is a name `mayFollow` may refuse (UTC under any name, or Etc/Unknown) and the zone in
 *  force, `inForce`, isn't it. Once the OS agrees and the write lands, the two match and this ends. */
export function followWaiting(device: string | null, inForce: string): boolean {
  if (!device) return false;
  if (device === "Etc/Unknown") return true;
  return isUtcName(device) && !sameZone(inForce, device);
}

/** What the operating system says about this computer's zone, beside what the webview said then. */
export interface OsZone {
  /** The OS's zone at the latest reading. */
  now: string;
  /** The OS's zone when PM started (its first reading). */
  atLaunch: string;
  /** The webview's own zone when `now` was read, or `null` when it can't say. */
  webview: string | null;
}

/** Whether the webview has missed a change of this computer's zone that the operating system already
 *  reports (an older WebKitGTK keeps the zone it started in), so only a restart catches PM up. The
 *  OS's reading must have CHANGED since PM started: an OS and a webview that already disagreed at
 *  launch (a stale /etc/timezone, a webview fallen back to UTC) are nothing a restart would fix.
 *  False when any zone can't be read or named: then nothing is known to disagree. */
export function restartNeeded(os: OsZone | null, at: Date): boolean {
  if (!os || !os.webview) return false;
  return (
    zonesAgree(os.now, os.atLaunch, at) === false && zonesAgree(os.webview, os.now, at) === false
  );
}

/** `day` as the same calendar date, at midnight in this computer's zone now, given the zone it was
 *  picked in: the calendar's cursor after the computer's zone changed. Going west, the old midnight
 *  reads as the evening before, so keeping the instant would move the view back a day. `day` itself
 *  when `was` can't be read. */
export function sameDateHere(day: Date, was: string): Date {
  try {
    return parseLocal(wallTimeOf(day, was).date, true) ?? day;
  } catch {
    return day;
  }
}

/** Two zones that keep different clocks. One this webview can't read differs only by name. The
 *  travel check (`lib/travelCheck.ts`) compares its zones through this too, so there is one rule. */
export function clocksDiffer(a: string, b: string, at: Date): boolean {
  const agree = zonesAgree(a, b, at);
  return agree === null ? a !== b : !agree;
}

export type ZoneNotice =
  | { kind: "restart"; os: string }
  | { kind: "refused"; zone: string; saved: string }
  | { kind: "travel"; finding: TravelFinding; device: string }
  | { kind: "mismatch"; saved: string; device: string };

/** The one line the Calendar and Focus tabs show, if any. A restart comes first: until PM restarts,
 *  the webview's zone (and so any comparison with it) is out of date. Then a zone Auto couldn't
 *  follow (`refused`: one the backend's list of time zones doesn't have yet). Then the travel check's
 *  line (`travel`, `fuseTravel`'s finding): it warns in Manual as in Auto, and replaces Manual's own
 *  line, which says the same thing with less. Then a Manual zone. */
export function zoneNotice(
  state: ZoneState & { os: OsZone | null; refused: string | null; travel?: TravelFinding | null },
  at: Date = new Date(),
): ZoneNotice | null {
  if (state.os && restartNeeded(state.os, at)) {
    return { kind: "restart", os: state.os.now };
  }
  if (state.mode !== "manual" && state.refused && state.refused === state.device) {
    return { kind: "refused", zone: state.refused, saved: state.saved };
  }
  if (state.travel && state.device) {
    return { kind: "travel", finding: state.travel, device: state.device };
  }
  const plan = reconcileZone(state, at);
  if (plan.mismatch && state.device) {
    return { kind: "mismatch", saved: state.saved, device: state.device };
  }
  return null;
}

/** The notice's words. Says which zone follows what, since that is what was confusing. `at` is now
 *  (the travel line's gap and day are worked out from it). */
export function zoneNoticeText(n: ZoneNotice, at: Date = new Date()): string {
  if (n.kind === "travel") return travelNoticeText(n.finding, n.device, at);
  if (n.kind === "restart") {
    return say(
      "This computer is now on {os}. Restart PM to follow your computer’s new time zone.",
      { os: n.os },
    );
  }
  if (n.kind === "refused") {
    // The backend reasons in UTC when no zone was ever stored.
    return say(
      "This computer is on {zone}, a time zone PM doesn’t know yet, so PM’s “today” and due dates still follow {x}. The calendar’s times follow this computer.",
      { zone: n.zone, x: n.saved || "UTC" },
    );
  }
  return say(
    "PM’s “today” and due dates follow {saved}, chosen in Settings; the calendar’s times follow this computer, on {device}.",
    { saved: n.saved, device: n.device },
  );
}

/** Everything a notice says, as one string. */
function noticeKey(n: ZoneNotice): string {
  if (n.kind === "restart") return JSON.stringify([n.kind, n.os]);
  if (n.kind === "refused") return JSON.stringify([n.kind, n.zone, n.saved]);
  if (n.kind === "travel") {
    const f = n.finding;
    return JSON.stringify([
      n.kind,
      f.zone,
      n.device,
      f.sources,
      f.landed?.at ?? "",
      f.landed?.day ?? "",
      f.landed?.kind ?? "",
      f.legId ?? "",
    ]);
  }
  return JSON.stringify([n.kind, n.saved, n.device]);
}

/** Whether two notices say the same, so the shared context can keep the one it has: worked out
 *  afresh each minute, a new object would re-render everything that reads the context. */
export function sameNotice(a: ZoneNotice | null, b: ZoneNotice | null): boolean {
  return a === b || (!!a && !!b && noticeKey(a) === noticeKey(b));
}

// --- putting the Manual line away -----------------------------------------------------------------

/** Per device (localStorage): the Manual line put away, as the two zones it named. */
export const MISMATCH_DISMISSED_KEY = "pm.timeZone.mismatchDismissed";

/** The Manual line's two zones, the key it is put away under; `null` for the other notices, which
 *  can't be put away (each asks for something: a restart, or a zone PM can't follow yet). */
export function mismatchKey(n: ZoneNotice): string | null {
  return n.kind === "mismatch" ? noticeKey(n) : null;
}

/** The Manual line put away on this computer, if any. It shows again once either zone changes. */
export function readMismatchDismissed(): string | null {
  try {
    return localStorage.getItem(MISMATCH_DISMISSED_KEY) || null;
  } catch {
    return null;
  }
}

/** Put the Manual line away until either of its zones changes. */
export function writeMismatchDismissed(key: string): void {
  try {
    localStorage.setItem(MISMATCH_DISMISSED_KEY, key);
  } catch {
    /* storage unavailable: it is put away for this visit only */
  }
}

// --- the one-time "it was" line in Settings ------------------------------------------------------

/** Per device (localStorage): the upgrade switched THIS computer's PM, so only its Settings says so. */
const WAS_KEY = "pm.timeZone.was";

/** Remember the zone an upgrade switched away from, for Settings to say once. */
export function writeZoneWas(zone: string): void {
  try {
    localStorage.setItem(WAS_KEY, zone);
  } catch {
    /* storage unavailable: the line just isn't shown */
  }
}

/** The zone an upgrade switched away from, if Settings hasn't shown it yet. */
export function readZoneWas(): string | null {
  try {
    return localStorage.getItem(WAS_KEY) || null;
  } catch {
    return null;
  }
}

/** Forget it: once it has been on screen, or as soon as the person changes the control. */
export function clearZoneWas(): void {
  try {
    localStorage.removeItem(WAS_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** The line Settings shows once after an upgrade switched the zone, beside a button that keeps the
 *  old zone (stored as Manual). */
export function zoneWasText(was: string): string {
  return say("PM now follows this computer’s time zone. It was set to {was}.", { was });
}
