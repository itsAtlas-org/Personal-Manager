// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// This computer's time zone as the webview reports it, kept current. `deviceTimeZoneOrNull()` is read
// once a minute, when the window regains focus and when it becomes visible again, because the zone
// changes under a running PM: a trip, or a clock set by hand. WebKitGTK 2.54 and later follow an OS
// change live; an older one keeps its first zone until restart, which `os_time_zone` tells apart.
//
// The calendar keys its body on this, so a change redraws the grid at once instead of leaving cards
// an hour off the now-line until the next event reload (#1172 D3).

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { sameDateHere } from "../lib/timeZoneMode";
import { useNowTick } from "../lib/useNowTick";
import { deviceTimeZoneOrNull } from "./timezones";

/** This computer's IANA zone, or `null` when the webview can't name one. Re-read on the minute tick,
 *  on focus and on visibility; a read that finds the same zone renders nothing new. */
export function useDeviceZone(): string | null {
  const [zone, setZone] = useState<string | null>(deviceTimeZoneOrNull);
  const tick = useNowTick();

  useEffect(() => {
    setZone(deviceTimeZoneOrNull());
  }, [tick]);

  useEffect(() => {
    const read = () => setZone(deviceTimeZoneOrNull());
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return zone;
}

/** Keep a day on screen the same DATE when this computer's zone changes under it (`zone`, from
 *  `useDeviceZone`): a midnight picked in the old zone becomes midnight in the new one, where the old
 *  instant could read as the day before. The Calendar's cursor and Focus's Upcoming grid both hold
 *  such a day, and a new one also redraws everything drawn from it. A layout effect, so the new day
 *  lands before the browser paints: a passive one let the remounted body show the old day for a
 *  frame. */
export function useSameDateAcrossZones(
  zone: string | null,
  setDay: Dispatch<SetStateAction<Date>>,
) {
  const was = useRef(zone);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = zone;
    if (!before || !zone || before === zone) return;
    setDay((day) => sameDateHere(day, before));
  }, [zone, setDay]);
}
