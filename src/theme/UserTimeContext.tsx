// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The app's single frontend source of truth for "where/when the user is": their time zones and their
// coordinates.
//
//   • timeZone   — the backend `time_zone` setting (the civil-day source of truth `resolve_zone` uses
//     server-side: Focus's "today", due soon, deadlines, the briefing), falling back to this
//     computer's zone until the read lands or when none is stored.
//   • deviceZone — this computer's zone as the webview reports it, re-read every minute, on focus and
//     on visibility (`useDeviceZone`). Every calendar grid is drawn in it (a product decision: the
//     PRIMARY grid stays device-local), and the calendar keys its body on it so a change redraws.
//   • notice     — the one line the Calendar and Focus tabs show when two of those disagree: a Manual
//     zone keeping different clocks from this computer's, a zone Auto couldn't follow (the backend
//     doesn't know it yet), or a webview that missed a change of the computer's zone and needs a
//     restart (`lib/timeZoneMode.ts`).
//   • coords     — the lat/long the solar features need (the theme's auto light/dark and the calendar's
//     sunrise/sunset "Day" range), via the shared `coordsFor`: a user override from the theme's
//     `autoLocation`, else the device zone's representative point.
//
// The extra time-zone columns read none of these: each formats absolute instants in its own zone.
//
// In the MAIN window (`surface="main"`) this is also where the stored zone is kept honest (#1172):
// Auto follows this computer, so whenever the stored zone differs from the device's it goes to
// `follow_time_zone`, which writes it unless the mode is Manual. That write sends no
// `pm:settings-changed` (an open Settings would say "Saved" for something nobody did there): this
// provider re-reads, and so does every reader of `timeZone`. The pop-out Calendar
// (`surface="calendar"`) reads and notices but never writes, and the briefing panel (no `surface`)
// only reads.
//
// Mounted INSIDE ThemeProvider (it reads `autoLocation` via useTheme). It cannot sit above the theme:
// ThemeProvider is the root and resolves Mode synchronously for a themed first paint, so the theme
// keeps owning `autoLocation` and reads coords through the same pure `coordsFor` — no upward
// dependency, no regression.

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { followTimeZone, getTimeZoneSetting, osTimeZone } from "../lib/ipc";
import {
  mayFollow,
  reconcileZone,
  sameNotice,
  writeZoneWas,
  zoneNotice,
  zoneWasAfterFollow,
  type OsZone,
  type ZoneNotice,
} from "../lib/timeZoneMode";
import type { TimeZoneMode, TimeZoneSetting } from "../lib/types";
import { useNowTick } from "../lib/useNowTick";
import { useTheme } from "./ThemeContext";
import { coordsFor, deviceTimeZone, deviceTimeZoneOrNull, type Coords } from "./timezones";
import { useDeviceZone } from "./useDeviceZone";

export interface UserTime {
  /** The stored IANA zone (the backend's "today"), or this computer's as a fallback. Kept current:
   *  re-read on focus, each minute and after the main window's reconcile writes, so the meeting strip
   *  and People count "tomorrow" in the zone the backend does. */
  timeZone: string;
  /** The stored zone as stored: "" when none was ever stored or it isn't read yet (`timeZone`
   *  falls back to this computer's). */
  storedZone: string;
  /** The stored mode; `null` when none was ever stored (read as Auto) or not read yet. */
  mode: TimeZoneMode | null;
  /** This computer's zone as the webview reports it right now, or `null` when it can't say. */
  deviceZone: string | null;
  /** What the Calendar and Focus tabs should say about the zones, if anything. */
  notice: ZoneNotice | null;
  /** The user's effective coordinates for solar math, or null when unknown. */
  coords: Coords | null;
}

/** Which window this is: the main window reconciles and notices, the pop-out Calendar only notices,
 *  and the briefing panel (no surface) only reads. */
export type UserTimeSurface = "main" | "calendar";

/** After launch, the OS zone is asked for about once a minute (on the minute tick, focus and
 *  visibility). A read is skipped only inside the last OS_READ_MS minus OS_READ_SLACK_MS, so a tick
 *  that comes a few milliseconds early (timer drift, render delay) still reads. */
const OS_READ_MS = 60_000;
const OS_READ_SLACK_MS = 5_000;

const UserTimeContext = createContext<UserTime | null>(null);

export function UserTimeProvider({
  children,
  surface,
}: {
  children: ReactNode;
  surface?: UserTimeSurface;
}) {
  const { autoLocation } = useTheme();
  const deviceZone = useDeviceZone();
  const tick = useNowTick();
  const [stored, setStored] = useState<TimeZoneSetting | null>(null);
  const [osZone, setOsZone] = useState<OsZone | null>(null);
  // Bumped by a focus, a return to visibility or a settings change: each re-reads the stored zone.
  const [reads, setReads] = useState(0);
  const follow = surface === "main";
  const notices = surface !== undefined;

  useEffect(() => {
    const bump = () => setReads((n) => n + 1);
    const onVisible = () => {
      if (document.visibilityState === "visible") bump();
    };
    // A zone change in Settings (or the reconcile below) dispatches `pm:settings-changed`.
    window.addEventListener("focus", bump);
    window.addEventListener("pm:settings-changed", bump);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", bump);
      window.removeEventListener("pm:settings-changed", bump);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // The stored zone and mode: at mount, on each bump above and on the minute tick (a change made in
  // another window sends no event here). The same answer keeps the same object, so nothing re-renders.
  useEffect(() => {
    let cancelled = false;
    getTimeZoneSetting()
      .then((s) => {
        if (cancelled) return;
        setStored((prev) => (prev && prev.zone === s.zone && prev.mode === s.mode ? prev : s));
      })
      .catch(() => {
        /* store not open (locked, curtained): keep what we had */
      });
    return () => {
      cancelled = true;
    };
  }, [reads, tick]);

  // The OS's own reading of the zone, to catch a webview that missed a change (only a restart helps
  // then). Once at mount, as the zone PM started in: an OS and a webview that disagreed from the start
  // (a stale /etc/timezone, a webview fallen back to UTC) are nothing a restart would fix, so only a
  // reading that has CHANGED since counts. Then on the minute tick, focus and visibility, about once
  // a minute: coming back to PM is when the zone may have moved under it, and the tick catches a
  // change made while PM sat in view. The webview's zone is read again as each answer lands, so one
  // that caught up while the OS was asked isn't taken for one left behind. `osRead` keeps the latest
  // answer as it came (`undefined` until the first): Auto follows a webview that says UTC only once
  // the OS agrees (`mayFollow`).
  const lastOsRead = useRef(0);
  const osAtLaunch = useRef<string | null>(null);
  const [osRead, setOsRead] = useState<string | null | undefined>(undefined);
  const readOs = useRef<() => void>(() => {});
  useEffect(() => {
    if (!notices) return;
    let cancelled = false;
    const take = (z: string | null) => {
      if (cancelled) return;
      setOsRead(z);
      if (z && !osAtLaunch.current) {
        osAtLaunch.current = z;
        return;
      }
      setOsZone(
        z && osAtLaunch.current
          ? { now: z, atLaunch: osAtLaunch.current, webview: deviceTimeZoneOrNull() }
          : null,
      );
    };
    osTimeZone()
      .then(take)
      .catch(() => {});
    const read = () => {
      const now = Date.now();
      if (now - lastOsRead.current < OS_READ_MS - OS_READ_SLACK_MS) return;
      lastOsRead.current = now;
      osTimeZone()
        .then(take)
        .catch(() => {});
    };
    readOs.current = read;
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      readOs.current = () => {};
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [notices]);
  // The minute tick, from the first one after mount (the mount itself asked above).
  const mountTick = useRef(tick);
  useEffect(() => {
    if (tick !== mountTick.current) readOs.current();
  }, [tick]);
  // The webview's zone moved: an OS reading from before it says nothing now (it would look like a
  // missed change), so drop it and let the next tick or focus ask again.
  useEffect(() => {
    setOsZone(null);
    lastOsRead.current = 0;
  }, [deviceZone]);

  // Main window only: Auto follows this computer. One write at a time, through `follow_time_zone`,
  // which never overwrites Manual (the mode read here may be a moment old). A zone the backend
  // refused (one chrono-tz doesn't know) isn't tried again until the computer's zone changes, and the
  // notice says PM's "today" stayed where it was. A write that failed for another reason (a store not
  // open) is the store's, not the zone's: nothing is said, and the minute tick asks again. A webview
  // that says UTC waits for the OS to agree (`mayFollow`): it may only have failed to tell.
  const writing = useRef(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (!follow || !stored) return;
    const zone = reconcileZone({
      mode: stored.mode,
      saved: stored.zone,
      device: deviceZone,
    }).follow;
    if (!zone || writing.current || zone === refused || !mayFollow(zone, osRead, tick)) return;
    writing.current = true;
    followTimeZone(zone)
      .then((r) => {
        if (r.outcome === "refused") {
          setRefused(zone);
          return;
        }
        if (r.outcome !== "manual") {
          const was = zoneWasAfterFollow(r.previous, zone);
          if (was) writeZoneWas(was);
        }
        setRefused(null);
        // No `pm:settings-changed`: see the header.
        setReads((n) => n + 1);
      })
      .catch(() => {
        /* the store's failure, not the zone's: the next tick asks again */
      })
      .finally(() => {
        writing.current = false;
      });
  }, [follow, stored, deviceZone, refused, osRead, tick]);

  // Reactive because `autoLocation` comes from the theme context, and because without an override
  // the coordinates are this computer's zone's: the same pure derivation the theme's auto-mode uses.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- coordsFor reads the zone `deviceZone` tracks
  const coords = useMemo(() => coordsFor(autoLocation), [autoLocation, deviceZone]);

  // Worked out again each minute (the clocks are compared from now), but the same words keep the
  // same object, so the context doesn't change and nothing reading it (App, every tab) re-renders.
  const lastNotice = useRef<ZoneNotice | null>(null);
  const notice = useMemo(() => {
    const next =
      notices && stored
        ? zoneNotice(
            {
              mode: stored.mode,
              saved: stored.zone,
              device: deviceZone,
              os: osZone,
              refused: follow ? refused : null,
            },
            tick,
          )
        : null;
    if (!sameNotice(lastNotice.current, next)) lastNotice.current = next;
    return lastNotice.current;
  }, [notices, stored, deviceZone, osZone, refused, follow, tick]);

  const value = useMemo<UserTime>(
    () => ({
      timeZone: stored?.zone || deviceTimeZone(),
      storedZone: stored?.zone ?? "",
      mode: stored?.mode ?? null,
      deviceZone,
      notice,
      coords,
    }),
    [stored, deviceZone, notice, coords],
  );
  return <UserTimeContext.Provider value={value}>{children}</UserTimeContext.Provider>;
}

export function useUserTime(): UserTime {
  const ctx = useContext(UserTimeContext);
  if (!ctx) throw new Error("useUserTime must be used within <UserTimeProvider>");
  return ctx;
}

/** `useUserTime`, or null outside the provider: for the zone notice, which has nothing to say about
 *  zones nobody is tracking (a surface rendered on its own, as in a test). */
export function useOptionalUserTime(): UserTime | null {
  return useContext(UserTimeContext);
}
