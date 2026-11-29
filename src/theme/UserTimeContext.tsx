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
//   • the travel line — the calendar's flights (`flight_evidence`, read on the minute tick, on focus
//     and visibility, and when a sync or a save rewrites the mirror) say you should be in a zone whose
//     clocks differ from this computer's (`lib/travelCheck.ts`: `whereYouShouldBe`, `fuseTravel`). It
//     joins `notice` as its `travel` kind. Legs answered "Not on this flight" are kept per device and
//     shared with the other window. The briefing panel takes no part.
//   • zoneChange — this computer's zone changed since PM last saw it (while PM was open, or between
//     two visits), so the Calendar can offer to keep the home zone as an extra column
//     (`lib/travelCheck.ts`). Both windows notice; the change is shared through localStorage, so an
//     answer in one clears it in the other, and the main window clears it at launch, so it lasts
//     one visit.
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
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  flightEvidence,
  followTimeZone,
  getTimeZoneSetting,
  onCalendarSynced,
  onCalendarWriteLanded,
  osTimeZone,
} from "../lib/ipc";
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
import {
  addNotThere,
  fuseTravel,
  liveTripHome,
  readNotThere,
  TRAVEL_NOT_THERE_KEY,
  whereYouShouldBe,
  readLastDevice,
  readTripHome,
  readZoneChange,
  tripHomeAfter,
  writeLastDevice,
  writeTripHome,
  writeZoneChange,
  zoneChangeStep,
  ZONE_CHANGE_KEY,
  type ZoneChange,
} from "../lib/travelCheck";
import type { FlightEvidence, TimeZoneMode, TimeZoneSetting } from "../lib/types";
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
  /** What they would say with the travel line left out: the line under it, shown once the travel
   *  line is put away with "Not now" (Manual's own line, which the travel line replaces only while
   *  it shows). The same as `notice` when that isn't the travel line. */
  noticeUnderTravel: ZoneNotice | null;
  /** This computer's zone changed (to other clocks) since PM last saw it, this visit, and nobody
   *  has answered the keep-home offer yet; `null` otherwise, and always in the briefing panel. */
  zoneChange: ZoneChange | null;
  /** The keep-home offer was answered (kept, replaced or "No thanks"): forget the change, in every
   *  window. */
  settleZoneChange: () => void;
  /** "Not on this flight": silence the leg with this id for good on this computer, in every window. */
  silenceLeg: (legId: string) => void;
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

  // The keep-home offer's change (travel check §3.1). Each trusted reading of this computer's zone
  // is compared with the last one seen, by either window and in any visit (`pm.timeZone.lastDevice`):
  // a change to other clocks becomes the offer, shared through localStorage so the other window
  // shows the same line. The change carries this trip's home (`pm.timeZone.tripHome`, else the zone
  // left), and the trip home is kept for the next hop, or cleared once the computer is back on it or
  // the trip has lasted 60 days (a move).
  // The main window's first reading is the launch: with no change it clears an offer left from an
  // earlier visit (an offer lasts one visit). A zone `mayFollow` won't trust yet
  // (UTC before the OS agrees, Etc/Unknown) is neither compared nor kept: a webview that briefly
  // couldn't tell would otherwise look like a trip from UTC. The briefing panel takes no part.
  // The pop-out starts from what is stored; the main window from its launch reading, so a stale offer
  // never flashes before it is cleared.
  const [zoneChange, setZoneChange] = useState<ZoneChange | null>(() =>
    notices && !follow ? readZoneChange() : null,
  );
  // Kept across StrictMode's second run of the effect, so the launch is taken once.
  const launched = useRef(false);
  useEffect(() => {
    if (!notices || !deviceZone) return;
    const now = new Date();
    if (!mayFollow(deviceZone, osRead, now)) return;
    const launch = follow && !launched.current;
    launched.current = true;
    // The trip home while it lasts (a lapsed one is cleared below, move or no move).
    const trip = liveTripHome(readTripHome(now.getTime()), now.getTime());
    const step = zoneChangeStep(readLastDevice(), deviceZone, launch, trip?.zone ?? null, now);
    if (step === "clear") {
      writeZoneChange(null);
      setZoneChange(null);
    } else if (step) {
      writeZoneChange(step);
      setZoneChange(step);
    }
    writeTripHome(step && step !== "clear" ? tripHomeAfter(step, trip, now) : trip);
    writeLastDevice(deviceZone);
  }, [notices, follow, deviceZone, osRead]);
  // An offer made or answered in the other window (the `storage` event fires in the OTHER windows of
  // this origin).
  useEffect(() => {
    if (!notices) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === ZONE_CHANGE_KEY) setZoneChange(readZoneChange());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [notices]);
  const settleZoneChange = useCallback(() => {
    writeZoneChange(null);
    setZoneChange(null);
  }, []);

  // The travel line's flights (travel check §1.3, §1.4). Read where a strip is drawn (the main window
  // and the pop-out, never the briefing panel): at mount, on each bump above (focus, visibility, a
  // settings change), on the minute tick, and whenever a sync or a save rewrites the mirror. The same
  // answer keeps the same object. A failed read keeps the last one: the store may be locked.
  const [evidence, setEvidence] = useState<FlightEvidence | null>(null);
  const [mirrorWrites, setMirrorWrites] = useState(0);
  useEffect(() => {
    if (!notices) return;
    let alive = true;
    const stops: (() => void)[] = [];
    const bump = () => setMirrorWrites((n) => n + 1);
    for (const listen of [onCalendarSynced, onCalendarWriteLanded]) {
      void listen(bump)
        .then((stop) => {
          if (alive) stops.push(stop);
          else stop();
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
      for (const stop of stops) stop();
    };
  }, [notices]);
  useEffect(() => {
    if (!notices) return;
    let cancelled = false;
    flightEvidence()
      .then((e) => {
        if (cancelled) return;
        setEvidence((prev) => (prev && JSON.stringify(prev) === JSON.stringify(e) ? prev : e));
      })
      .catch(() => {
        /* store not open: keep what we had */
      });
    return () => {
      cancelled = true;
    };
  }, [notices, reads, tick, mirrorWrites]);
  // The legs answered "Not on this flight" on this computer, and in the other window.
  const [notThere, setNotThere] = useState<string[]>(readNotThere);
  useEffect(() => {
    if (!notices) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === TRAVEL_NOT_THERE_KEY) setNotThere(readNotThere());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [notices]);
  const silenceLeg = useCallback((legId: string) => setNotThere(addNotThere(legId)), []);
  // Where the flights say you are, against this computer's zone. Only a zone PM would follow counts
  // as this computer's (`mayFollow`: never Etc/Unknown, and UTC only once the OS agrees), so a webview
  // that couldn't tell never reads as "still on UTC". No location yet (it comes with the location
  // opt-in), so the hint has nothing to carry.
  const travel = useMemo(() => {
    if (!notices || !evidence) return null;
    const device = deviceZone && mayFollow(deviceZone, osRead, tick) ? deviceZone : null;
    return fuseTravel({
      device,
      flight: whereYouShouldBe(evidence.legs, tick, notThere),
      location: null,
      hint: evidence.hint,
      now: tick,
    });
  }, [notices, evidence, deviceZone, osRead, notThere, tick]);

  // Reactive because `autoLocation` comes from the theme context, and because without an override
  // the coordinates are this computer's zone's: the same pure derivation the theme's auto-mode uses.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- coordsFor reads the zone `deviceZone` tracks
  const coords = useMemo(() => coordsFor(autoLocation), [autoLocation, deviceZone]);

  // Worked out again each minute (the clocks are compared from now), but the same words keep the
  // same object, so the context doesn't change and nothing reading it (App, every tab) re-renders.
  const lastNotice = useRef<ZoneNotice | null>(null);
  const lastUnder = useRef<ZoneNotice | null>(null);
  const [notice, noticeUnderTravel] = useMemo(() => {
    const state =
      notices && stored
        ? {
            mode: stored.mode,
            saved: stored.zone,
            device: deviceZone,
            os: osZone,
            refused: follow ? refused : null,
          }
        : null;
    const next = state ? zoneNotice({ ...state, travel }, tick) : null;
    const under = state && travel ? zoneNotice(state, tick) : next;
    if (!sameNotice(lastNotice.current, next)) lastNotice.current = next;
    if (!sameNotice(lastUnder.current, under)) lastUnder.current = under;
    return [lastNotice.current, lastUnder.current];
  }, [notices, stored, deviceZone, osZone, refused, follow, travel, tick]);

  const value = useMemo<UserTime>(
    () => ({
      timeZone: stored?.zone || deviceTimeZone(),
      storedZone: stored?.zone ?? "",
      mode: stored?.mode ?? null,
      deviceZone,
      notice,
      noticeUnderTravel,
      zoneChange,
      settleZoneChange,
      silenceLeg,
      coords,
    }),
    [
      stored,
      deviceZone,
      notice,
      noticeUnderTravel,
      zoneChange,
      settleZoneChange,
      silenceLeg,
      coords,
    ],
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
