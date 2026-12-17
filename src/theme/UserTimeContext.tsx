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
  getTravelLocation,
  locationZone,
  onCalendarSynced,
  onCalendarWriteLanded,
  osTimeZone,
  setTravelLocation,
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
  locationEvidence,
  needsConfirm,
  NO_FLIGHT,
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
import type {
  FlightEvidence,
  LocationReason,
  LocationState,
  TimeZoneMode,
  TimeZoneSetting,
} from "../lib/types";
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
  /** The travel check's location (spec 1.5, 4.3): whether this computer is opted in (`null` until
   *  read) and what Rust last said about where it is (zone names, never a position; `null` until
   *  asked, after a switch, or when the store can't be read). */
  travelLocation: { optedIn: boolean | null; state: LocationState | null };
  /** Opt this computer in or out (the main window only; elsewhere it does nothing). Drops the
   *  readings at once; on opting in, asks for a read straight away, so the system's own prompt
   *  appears while the person is still in Settings. Resolves to the opt-in as stored. */
  setTravelLocationOn: (on: boolean) => Promise<boolean>;
  /** "Check again" after a failed read (the main window, opted in; elsewhere it does nothing): starts
   *  afresh as switching on does, so the hour's wait after a failure is over, and reads straight
   *  away. Settles once that read has answered; rejects only when the switch couldn't be written. */
  checkTravelLocationAgain: () => Promise<void>;
  /** The user's effective coordinates for solar math, or null when unknown. */
  coords: Coords | null;
}

/** Which window this is: the main window reconciles and notices, the pop-out Calendar only notices,
 *  and the briefing panel (no surface) only reads. */
export type UserTimeSurface = "main" | "calendar";

/** The first location read waits this long after the main window opens (spec 4.3), so a launch
 *  isn't greeted by the system's location indicator. */
export const LOCATION_LAUNCH_MS = 30_000;
/** The confirming read comes this long after a read that would change the line (spec 1.5); a few
 *  seconds over the 10 minutes, so the reading it confirms is surely old enough for Rust. */
export const LOCATION_CONFIRM_MS = 10 * 60_000 + 5_000;
/** ...and at least this long after the newest fix's own time: the confirming fix may be up to 5
 *  minutes old (Rust's MAX_FIX_AGE) and must still be 10 minutes newer than the first. */
export const LOCATION_CONFIRM_FIX_MS = 15 * 60_000 + 5_000;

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
  // Where the flights say you are now, and this computer's zone as PM trusts it (`mayFollow`: never
  // Etc/Unknown, and UTC only once the OS agrees, so a webview that couldn't tell never reads as
  // "still on UTC").
  const flight = useMemo(
    () => (evidence ? whereYouShouldBe(evidence.legs, tick, notThere) : NO_FLIGHT),
    [evidence, notThere, tick],
  );
  const trustedDevice = deviceZone && mayFollow(deviceZone, osRead, tick) ? deviceZone : null;

  // The travel check's location (spec 1.5, 4.3). Rust decides whether a read is due and remembers the
  // answers; this side says why it asks, and when:
  //   • only while this computer is opted in. The opt-in is read at mount, on each bump above
  //     (focus, visibility, a settings change: App sends one once a locked vault opens, and when this
  //     instance becomes the writer), and on the minute tick while it is still unknown, so a vault
  //     that booted locked picks it up once it opens;
  //   • the main window only: `launch` 30 s after it opens, and nothing else before that; then
  //     `focus` on focus or visibility, `zone_change` when this computer's zone changes, and one
  //     `confirm` after a first read that would change the line (`needsConfirm`), timed so the
  //     confirming fix can be 10 minutes newer than the first even if the system hands back one up to
  //     5 minutes old;
  //   • never while a flight is in the air or between legs (Rust doesn't know flight times);
  //   • `peek` (only what Rust remembers, never a read) once the opt-in is known and on the minute
  //     tick, in both windows, so each picks up what the other's reads found.
  // A read can take over a minute: nothing waits on one. An answer that arrives after the switch
  // moved (`locGen`) is dropped, and the same answer keeps the same object.
  const [locOptIn, setLocOptIn] = useState<boolean | null>(null);
  const [locState, setLocState] = useState<LocationState | null>(null);
  const locGen = useRef(0);
  const optInRef = useRef<boolean | null>(null);
  optInRef.current = locOptIn;
  // Kept here as well as in state: a switch turning it off holds every ask back at once.
  const switching = useRef(false);
  const flyingRef = useRef(false);
  flyingRef.current = flight.state === "in_air" || flight.state === "connecting";
  const launchAsked = useRef(false);
  const mountedAt = useRef(Date.now());
  // The newest fix a confirm's answer carried: that read never gets a confirm of its own, so at most
  // one automatic confirm follows each first read. Keyed on the fix's own time, so readings dropped
  // for a while (a failed ask) and brought back by a peek are still known as answered. Reset by the
  // switch, and lost when the window reloads: Rust's memory outlives the page, so a reload within 3
  // hours of a confirm that disagreed may allow one more (Rust's own cadence still bounds it).
  const [confirmedAt, setConfirmedAt] = useState<string | null>(null);
  // Settles once the answer has been taken in (or dropped), so "Check again" can wait for its read.
  const readLocation = useCallback(
    async (reason: LocationReason): Promise<void> => {
      if (!notices || optInRef.current !== true || switching.current) return;
      const why: LocationReason = follow ? reason : "peek";
      if (why !== "peek" && flyingRef.current) return;
      // Nothing reads before the launch read: a focus or a zone change in the first 30 seconds
      // waits, so a launch isn't greeted by the system's location indicator.
      if (why !== "peek" && why !== "launch" && !launchAsked.current) return;
      const gen = locGen.current;
      await locationZone(why)
        .then((s) => {
          if (gen !== locGen.current) return;
          if (s.status === "not_opted_in") {
            setLocOptIn(false);
            setLocState(null);
            return;
          }
          if (why === "confirm" && s.reads[0]) setConfirmedAt(s.reads[0].at);
          setLocState((prev) => (prev && JSON.stringify(prev) === JSON.stringify(s) ? prev : s));
        })
        .catch(() => {
          // The store isn't open: no location.
          if (gen === locGen.current) setLocState(null);
        });
    },
    [notices, follow],
  );
  const askLocation = useCallback(
    (reason: LocationReason) => {
      void readLocation(reason);
    },
    [readLocation],
  );
  // The opt-in (see above): on each bump, and each minute while unknown.
  const optInTick = locOptIn === null ? tick.getTime() : 0;
  useEffect(() => {
    if (!notices) return;
    let cancelled = false;
    const gen = locGen.current;
    getTravelLocation()
      .then((on) => {
        if (cancelled || gen !== locGen.current) return;
        setLocOptIn(on);
        if (!on) setLocState(null);
      })
      .catch(() => {
        /* store not open (locked): unknown still, so the next minute asks again */
      });
    return () => {
      cancelled = true;
    };
  }, [notices, reads, optInTick]);
  // What Rust already remembers, once the opt-in is known, and then each minute.
  useEffect(() => {
    if (locOptIn) askLocation("peek");
  }, [locOptIn, askLocation, tick]);
  // `launch`, 30 s after the main window opened (counted from mount, whenever the opt-in lands).
  useEffect(() => {
    if (!follow || !locOptIn || launchAsked.current) return;
    const wait = Math.max(0, mountedAt.current + LOCATION_LAUNCH_MS - Date.now());
    const timer = setTimeout(() => {
      // "Check again" in the first 30 seconds was the launch read already.
      if (launchAsked.current) return;
      launchAsked.current = true;
      askLocation("launch");
    }, wait);
    return () => clearTimeout(timer);
  }, [follow, locOptIn, askLocation]);
  // `focus` on focus or becoming visible (the pop-out peeks then).
  useEffect(() => {
    if (!notices) return;
    const onFocus = () => askLocation("focus");
    const onVisible = () => {
      if (document.visibilityState === "visible") askLocation("focus");
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [notices, askLocation]);
  // `zone_change` when this computer's zone changes while PM is open (not at mount).
  const lastZone = useRef(deviceZone);
  useEffect(() => {
    if (lastZone.current === deviceZone) return;
    lastZone.current = deviceZone;
    askLocation("zone_change");
  }, [deviceZone, askLocation]);
  // `confirm`: one timer, armed when a confirming read is wanted (worked out from everything the
  // line rests on: this computer's zone, the flights, the hint, the legs silenced, the reads) and
  // the newest read didn't come from a confirm itself, so at most one automatic confirm follows each
  // first read. It restarts only when that turns true or a new newest read lands, not on every tick,
  // and is cleared when no longer wanted, on opting out and on unmount.
  const hint = evidence?.hint ?? false;
  const wantsConfirm = useMemo(
    () =>
      follow &&
      locOptIn === true &&
      needsConfirm({
        device: trustedDevice,
        flight,
        hint,
        now: new Date(Math.max(Date.now(), tick.getTime())),
        state: locState,
      }),
    [follow, locOptIn, trustedDevice, flight, hint, locState, tick],
  );
  const newestAt = locState?.reads[0]?.at ?? null;
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearConfirm = useCallback(() => {
    if (confirmTimer.current) clearTimeout(confirmTimer.current);
    confirmTimer.current = null;
  }, []);
  const wantsRef = useRef(false);
  wantsRef.current = wantsConfirm;
  useEffect(() => {
    clearConfirm();
    if (!wantsConfirm || !newestAt || newestAt === confirmedAt) return;
    // At least 10 min 5 s from now, and 15 min 5 s from the newest fix's own time: the confirming
    // fix may be up to 5 minutes old (Rust's MAX_FIX_AGE) and must still be 10 minutes newer.
    const wait = Math.max(
      LOCATION_CONFIRM_MS,
      Date.parse(newestAt) + LOCATION_CONFIRM_FIX_MS - Date.now(),
    );
    confirmTimer.current = setTimeout(() => {
      confirmTimer.current = null;
      if (wantsRef.current) askLocation("confirm");
    }, wait);
  }, [wantsConfirm, newestAt, confirmedAt, askLocation, clearConfirm]);
  useEffect(() => clearConfirm, [clearConfirm]);
  // The switch (Settings, the main window): drop the readings at once (turning off also holds every
  // ask back while the write is pending), write, then ask for a read when it is on. A write that
  // fails reads the opt-in and what Rust remembers again, so the switch and its line come back as
  // they were, and hands the failure to Settings. Also hands back the read it asked for, which
  // "Check again" waits on.
  const switchLocation = useCallback(
    async (on: boolean): Promise<{ now: boolean; read: Promise<void> }> => {
      if (!follow) return { now: optInRef.current === true, read: Promise.resolve() };
      locGen.current += 1;
      setLocState(null);
      clearConfirm();
      if (!on) switching.current = true;
      let now: boolean;
      try {
        now = await setTravelLocation(on);
      } catch (e) {
        switching.current = false;
        locGen.current += 1;
        const gen = locGen.current;
        void getTravelLocation()
          .then((stored) => {
            if (gen !== locGen.current) return;
            setLocOptIn(stored);
            optInRef.current = stored;
            if (stored) askLocation("peek");
          })
          .catch(() => {
            /* still not open: the opt-in stays as it was */
          });
        if (optInRef.current) askLocation("peek");
        throw e;
      }
      switching.current = false;
      locGen.current += 1;
      setLocState(null);
      setLocOptIn(now);
      optInRef.current = now;
      setConfirmedAt(null);
      if (!now) return { now, read: Promise.resolve() };
      // This is the launch read: the 30-second one isn't asked again.
      launchAsked.current = true;
      return { now, read: readLocation("launch") };
    },
    [follow, askLocation, readLocation, clearConfirm],
  );
  const setTravelLocationOn = useCallback(
    async (on: boolean) => (await switchLocation(on)).now,
    [switchLocation],
  );
  // "Check again" after a failed read: switching on again is what makes Rust forget the failure and
  // its hour's wait (the memory starts afresh, as flipping the switch off and on does), and the
  // switch's own read is the new attempt. Settles once that read has answered.
  const checkTravelLocationAgain = useCallback(async () => {
    if (!follow || optInRef.current !== true) return;
    const { read } = await switchLocation(true);
    await read;
  }, [follow, switchLocation]);
  // Judged against the clock now, not the last minute tick: a read that has just landed is newer
  // than the tick, and would otherwise look stamped in the future (stale) for up to a minute.
  const location = useMemo(
    () =>
      notices && locOptIn
        ? locationEvidence(locState, new Date(Math.max(Date.now(), tick.getTime())))
        : null,
    [notices, locOptIn, locState, tick],
  );

  // Where you seem to be, against this computer's zone: the flights and the location fused (spec
  // 1.6). A confirmed location warns on its own, so the line doesn't wait on the flights' read.
  const travel = useMemo(() => {
    if (!notices || (!evidence && !location)) return null;
    return fuseTravel({
      device: trustedDevice,
      flight,
      location,
      hint,
      now: tick,
    });
  }, [notices, evidence, location, trustedDevice, flight, hint, tick]);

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

  const travelLocation = useMemo(
    () => ({ optedIn: locOptIn, state: locState }),
    [locOptIn, locState],
  );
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
      travelLocation,
      setTravelLocationOn,
      checkTravelLocationAgain,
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
      travelLocation,
      setTravelLocationOn,
      checkTravelLocationAgain,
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
