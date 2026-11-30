// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The travel check's keep-home slice (travel-check spec §2.2, §3): adding a zone column within the
// 3-column limit, where an extra nobody can see counts as a free slot and is never offered for
// replacing; the zones PM added taking themselves away once the computer keeps their clocks, while
// the person's own stay; noticing that the computer moved (while open and between visits); and
// which zone "home" is. Every clock comparison takes a fixed instant, so nothing depends on today's
// date or the machine's zone.

import { beforeEach, describe, expect, it } from "vitest";
import type { Calendar, CalendarAccount } from "./types";
import {
  accountHomeZone,
  addHomeOfferDismissed,
  addZonePlan,
  applyZoneAdd,
  drawnColumns,
  expireTripExtras,
  HOME_OFFER_DISMISSED_KEY,
  liveTripHome,
  TRIP_HOME_DAYS,
  type TripHome,
  homeOffer,
  homeOfferKey,
  homeOfferText,
  LAST_DEVICE_KEY,
  readHomeOfferDismissed,
  readLastDevice,
  readTripExtras,
  readTripHome,
  readZoneChange,
  TRIP_EXTRAS_KEY,
  TRIP_HOME_KEY,
  tripExtrasAfter,
  tripHomeAfter,
  writeLastDevice,
  writeTripExtras,
  writeTripHome,
  writeZoneChange,
  ZONE_CHANGE_KEY,
  zoneChangeStep,
} from "./travelCheck";

// A winter instant: London and Paris an hour apart, neither mid-change.
const AT = new Date("2026-01-15T12:00:00Z");
const LONDON = "Europe/London";
const PARIS = "Europe/Paris";
const BERLIN = "Europe/Berlin";
const NEW_YORK = "America/New_York";
const TOKYO = "Asia/Tokyo";
const SYDNEY = "Australia/Sydney";

beforeEach(() => localStorage.clear());

describe("drawnColumns", () => {
  it("is the extras gutterZones keeps, then this computer's", () => {
    expect(drawnColumns([TOKYO, SYDNEY], LONDON)).toEqual([TOKYO, SYDNEY, LONDON]);
    // In Paris, a saved Paris has no column of its own: the computer's column is Paris.
    expect(drawnColumns([PARIS, TOKYO], PARIS)).toEqual([TOKYO, PARIS]);
    expect(drawnColumns([TOKYO], null)).toEqual([TOKYO]);
  });
});

describe("addZonePlan", () => {
  const plan = (zone: string, extras: string[], local: string) =>
    addZonePlan(zone, extras, local, AT);

  it("adds into a free slot", () => {
    expect(plan(LONDON, [], PARIS)).toEqual({ kind: "add" });
  });

  it("adds into the one slot left", () => {
    expect(plan(LONDON, [TOKYO], PARIS)).toEqual({ kind: "add" });
  });

  it("with both slots full, offers the two visible extras to replace", () => {
    expect(plan(LONDON, [TOKYO, SYDNEY], PARIS)).toEqual({
      kind: "replace",
      choices: [TOKYO, SYDNEY],
    });
  });

  it("offers nothing when a column already keeps the zone's clocks", () => {
    // London itself, and Lisbon, which keeps London's clocks all year.
    expect(plan(LONDON, [LONDON], PARIS)).toEqual({ kind: "none" });
    expect(plan(LONDON, ["Europe/Lisbon"], PARIS)).toEqual({ kind: "none" });
  });

  it("offers nothing when the zone is the computer's own, or keeps its clocks", () => {
    expect(plan(PARIS, [], PARIS)).toEqual({ kind: "none" });
    expect(plan(BERLIN, [TOKYO, SYDNEY], PARIS)).toEqual({ kind: "none" });
  });

  it("counts an extra that is the computer's own zone as free, and never offers it", () => {
    // Paris is saved but has no column (the computer is in Paris): one visible extra, so a plain add.
    expect(plan(LONDON, [PARIS, TOKYO], PARIS)).toEqual({ kind: "add" });
    // Another name for the same place is hidden the same way (gutterZones' sameZone).
    const device = new Intl.DateTimeFormat("en", { timeZone: "Asia/Kolkata" }).resolvedOptions()
      .timeZone;
    const other = device === "Asia/Kolkata" ? "Asia/Calcutta" : "Asia/Kolkata";
    expect(plan(LONDON, [other, TOKYO], device)).toEqual({ kind: "add" });
  });

  it("never lists a hidden extra among the choices", () => {
    // The saved list holds two at most, so a hidden one always leaves a free slot (above). Handed a
    // longer list, the choices are still the visible extras only.
    expect(addZonePlan(LONDON, [PARIS, TOKYO, SYDNEY], PARIS, AT)).toEqual({
      kind: "replace",
      choices: [TOKYO, SYDNEY],
    });
  });
});

describe("applyZoneAdd", () => {
  const apply = (zone: string, extras: string[], local: string, replace?: string) =>
    applyZoneAdd(zone, extras, local, replace);

  it("appends into a free slot", () => {
    expect(apply(LONDON, [TOKYO], PARIS)).toEqual([TOKYO, LONDON]);
  });

  it("replaces the extra the person picked, in its place", () => {
    expect(apply(LONDON, [TOKYO, SYDNEY], PARIS, TOKYO)).toEqual([LONDON, SYDNEY]);
  });

  it("silently replaces an extra nobody can see, in its place", () => {
    expect(apply(LONDON, [PARIS, TOKYO], PARIS)).toEqual([LONDON, TOKYO]);
  });

  it("never drops a visible extra unasked", () => {
    expect(apply(LONDON, [TOKYO, SYDNEY], PARIS)).toEqual([TOKYO, SYDNEY]);
    // A pick that isn't saved changes nothing either.
    expect(apply(LONDON, [TOKYO, SYDNEY], PARIS, NEW_YORK)).toEqual([TOKYO, SYDNEY]);
  });

  it("adds a zone already saved once", () => {
    expect(apply(TOKYO, [TOKYO], PARIS)).toEqual([TOKYO]);
  });
});

describe("trip extras", () => {
  it("round-trips, and reads junk as none", () => {
    writeTripExtras([LONDON]);
    expect(readTripExtras()).toEqual([LONDON]);
    for (const raw of ["", "{", '"x"', "{}", JSON.stringify([1, "Not/AZone", null])]) {
      localStorage.setItem(TRIP_EXTRAS_KEY, raw);
      expect(readTripExtras()).toEqual([]);
    }
    localStorage.setItem(TRIP_EXTRAS_KEY, JSON.stringify([LONDON, LONDON, TOKYO, SYDNEY]));
    // Each once, and no more than there are extra columns (the newest).
    expect(readTripExtras()).toEqual([TOKYO, SYDNEY]);
  });

  it("forgets a trip zone no longer saved, and records one just added", () => {
    expect(tripExtrasAfter([LONDON, TOKYO], [TOKYO])).toEqual([TOKYO]);
    expect(tripExtrasAfter([TOKYO], [TOKYO, LONDON], LONDON)).toEqual([TOKYO, LONDON]);
    // A replaced trip zone goes with it.
    expect(tripExtrasAfter([TOKYO], [LONDON, SYDNEY], LONDON)).toEqual([LONDON]);
  });

  it("takes a trip extra away once the computer keeps its clocks", () => {
    // PM added Paris on the trip; the computer is now set to Paris.
    expect(expireTripExtras([PARIS, TOKYO], [PARIS], PARIS, AT)).toEqual({
      extras: [TOKYO],
      trip: [],
    });
    // Berlin keeps Paris's clocks all year: the column would say what the computer's says.
    expect(expireTripExtras([PARIS, TOKYO], [PARIS], BERLIN, AT)).toEqual({
      extras: [TOKYO],
      trip: [],
    });
  });

  it("never takes away a zone the person added", () => {
    expect(expireTripExtras([PARIS, TOKYO], [], PARIS, AT)).toBeNull();
    expect(expireTripExtras([PARIS, TOKYO], [TOKYO], PARIS, AT)).toBeNull();
  });

  it("keeps a trip extra while the computer is elsewhere, and changes nothing then", () => {
    expect(expireTripExtras([LONDON], [LONDON], PARIS, AT)).toBeNull();
    expect(expireTripExtras([LONDON], [LONDON], null, AT)).toBeNull();
  });

  it("forgets trip entries for zones no longer saved", () => {
    expect(expireTripExtras([TOKYO], [LONDON], PARIS, AT)).toEqual({ extras: [TOKYO], trip: [] });
  });
});

describe("noticing a move", () => {
  it("keeps the last zone seen, valid names only", () => {
    expect(readLastDevice()).toBeNull();
    writeLastDevice(PARIS);
    expect(readLastDevice()).toBe(PARIS);
    localStorage.setItem(LAST_DEVICE_KEY, "Not/AZone");
    expect(readLastDevice()).toBeNull();
  });

  it("keeps the change for the visit, and reads junk as none", () => {
    writeZoneChange({ prev: PARIS, next: NEW_YORK, home: LONDON });
    expect(readZoneChange()).toEqual({ prev: PARIS, next: NEW_YORK, home: LONDON });
    // A change stored without a usable home: the zone it left.
    localStorage.setItem(ZONE_CHANGE_KEY, JSON.stringify({ prev: LONDON, next: PARIS }));
    expect(readZoneChange()).toEqual({ prev: LONDON, next: PARIS, home: LONDON });
    localStorage.setItem(
      ZONE_CHANGE_KEY,
      JSON.stringify({ prev: LONDON, next: PARIS, home: "Not/AZone" }),
    );
    expect(readZoneChange()).toEqual({ prev: LONDON, next: PARIS, home: LONDON });
    writeZoneChange(null);
    expect(localStorage.getItem(ZONE_CHANGE_KEY)).toBeNull();
    for (const raw of [
      "{",
      "null",
      "[]",
      JSON.stringify({ prev: LONDON }),
      '{"prev":1,"next":2}',
    ]) {
      localStorage.setItem(ZONE_CHANGE_KEY, raw);
      expect(readZoneChange()).toBeNull();
    }
    localStorage.setItem(ZONE_CHANGE_KEY, JSON.stringify({ prev: "Not/AZone", next: PARIS }));
    expect(readZoneChange()).toBeNull();
  });

  it("is a change when the clocks differ, while open or at launch", () => {
    const change = { prev: LONDON, next: PARIS, home: LONDON };
    expect(zoneChangeStep(LONDON, PARIS, false, null, AT)).toEqual(change);
    expect(zoneChangeStep(LONDON, PARIS, true, null, AT)).toEqual(change);
    // Mid-trip, the change carries the trip's home rather than the stop it left.
    expect(zoneChangeStep(PARIS, NEW_YORK, false, LONDON, AT)).toEqual({
      prev: PARIS,
      next: NEW_YORK,
      home: LONDON,
    });
  });

  it("is no change for the same clocks under another name", () => {
    expect(zoneChangeStep(LONDON, "Europe/Lisbon", false, null, AT)).toBeNull();
    expect(zoneChangeStep(PARIS, PARIS, false, LONDON, AT)).toBeNull();
  });

  it("clears an earlier visit's offer at launch when nothing changed", () => {
    expect(zoneChangeStep(PARIS, PARIS, true, null, AT)).toBe("clear");
    expect(zoneChangeStep(LONDON, "Europe/Lisbon", true, null, AT)).toBe("clear");
    // The first reading ever has nothing to compare with.
    expect(zoneChangeStep(null, PARIS, true, null, AT)).toBe("clear");
    expect(zoneChangeStep(null, PARIS, false, null, AT)).toBeNull();
  });
});

describe("this trip's home", () => {
  const T = AT.getTime();
  const DAY = 86_400_000;

  it("round-trips with its start, clears, and reads junk as none", () => {
    expect(readTripHome(T)).toBeNull();
    writeTripHome({ zone: LONDON, since: T - DAY });
    expect(readTripHome(T)).toEqual({ zone: LONDON, since: T - DAY });
    writeTripHome(null);
    expect(localStorage.getItem(TRIP_HOME_KEY)).toBeNull();
    for (const raw of [
      "Not/AZone",
      "{",
      "[]",
      JSON.stringify({ zone: "Not/AZone", since: T }),
      JSON.stringify({ zone: LONDON }),
      JSON.stringify({ zone: LONDON, since: "yesterday" }),
    ]) {
      localStorage.setItem(TRIP_HOME_KEY, raw);
      expect(readTripHome(T)).toBeNull();
    }
  });

  it("takes a plain zone name, stored without a start, as started now", () => {
    localStorage.setItem(TRIP_HOME_KEY, LONDON);
    expect(readTripHome(T)).toEqual({ zone: LONDON, since: T });
  });

  it("takes a start after now (a clock that ran fast) as now", () => {
    writeTripHome({ zone: LONDON, since: T + DAY });
    expect(readTripHome(T)).toEqual({ zone: LONDON, since: T });
  });

  it("lapses at 60 days, not before", () => {
    const home = { zone: LONDON, since: T - TRIP_HOME_DAYS * DAY };
    expect(TRIP_HOME_DAYS).toBe(60);
    expect(liveTripHome(home, T)).toBeNull();
    expect(liveTripHome(home, T - 1)).toEqual(home);
    expect(liveTripHome(null, T)).toBeNull();
  });

  it("starts at the zone left, keeps its start for the next hop, and goes once the computer is back", () => {
    const started = { zone: LONDON, since: T - DAY };
    expect(tripHomeAfter({ prev: LONDON, next: PARIS, home: LONDON }, null, AT)).toEqual({
      zone: LONDON,
      since: T,
    });
    expect(tripHomeAfter({ prev: PARIS, next: NEW_YORK, home: LONDON }, started, AT)).toBe(started);
    expect(tripHomeAfter({ prev: NEW_YORK, next: LONDON, home: LONDON }, started, AT)).toBeNull();
    // Back on home's clocks under another name counts as back.
    expect(
      tripHomeAfter({ prev: NEW_YORK, next: "Europe/Lisbon", home: LONDON }, started, AT),
    ).toBeNull();
  });
});

describe("accountHomeZone", () => {
  const acct = (id: string, provider: string): Pick<CalendarAccount, "id" | "provider"> => ({
    id,
    provider,
  });
  const cal = (
    source_id: string,
    time_zone: string | null,
    is_primary = true,
  ): Pick<Calendar, "source_id" | "is_primary" | "time_zone"> => ({
    source_id,
    is_primary,
    time_zone,
  });

  it("is the first Google account's primary calendar zone, with two accounts on different zones", () => {
    const accounts = [acct("gcal:a@x", "google"), acct("gcal:b@x", "google")];
    const calendars = [cal("gcal:b@x", NEW_YORK), cal("gcal:a@x", LONDON)];
    expect(accountHomeZone(accounts, calendars)).toBe(LONDON);
    // The order is the accounts', so the other way round the other zone wins.
    expect(accountHomeZone([...accounts].reverse(), calendars)).toBe(NEW_YORK);
  });

  it("skips Outlook and subscriptions to the first Google account", () => {
    const accounts = [acct("outlook:a@x", "microsoft"), acct("gcal:b@x", "google")];
    const calendars = [cal("outlook:a@x", TOKYO), cal("gcal:b@x", LONDON)];
    expect(accountHomeZone(accounts, calendars)).toBe(LONDON);
  });

  it("is none with no Google account (Outlook only)", () => {
    expect(
      accountHomeZone([acct("outlook:a@x", "microsoft")], [cal("outlook:a@x", TOKYO)]),
    ).toBeNull();
  });

  it("reads only the primary calendar, and only the first account's", () => {
    const accounts = [acct("gcal:a@x", "google"), acct("gcal:b@x", "google")];
    expect(
      accountHomeZone(accounts, [cal("gcal:a@x", TOKYO, false), cal("gcal:b@x", LONDON)]),
    ).toBeNull();
    expect(accountHomeZone(accounts, [cal("gcal:a@x", null), cal("gcal:b@x", LONDON)])).toBeNull();
    expect(accountHomeZone(accounts, [cal("gcal:a@x", "Not/AZone")])).toBeNull();
  });
});

describe("homeOffer", () => {
  const offer = (
    change: { prev: string; next: string; home?: string } | null,
    accountHome: string | null,
    extras: string[] = [],
    dismissed: string[] = [],
  ) =>
    homeOffer({
      change: change && { ...change, home: change.home ?? change.prev },
      accountHome,
      drawn: drawnColumns(extras, change?.next ?? null),
      dismissed,
      at: AT,
    });

  it("offers the Google zone when it differs from the new zone", () => {
    expect(offer({ prev: LONDON, next: PARIS }, LONDON)).toBe(LONDON);
  });

  it("offers nothing on the way home: the Google zone keeps the new zone's clocks", () => {
    expect(offer({ prev: PARIS, next: LONDON }, LONDON)).toBeNull();
    // The same clocks under another name are home too.
    expect(offer({ prev: PARIS, next: LONDON }, "Europe/Lisbon")).toBeNull();
  });

  it("offers nothing on the way home even with no columns to compare", () => {
    // This computer's own column usually says so too, but it isn't drawn when the webview can't
    // name the zone: back home is its own rule.
    const back = { prev: NEW_YORK, next: LONDON, home: LONDON };
    expect(
      homeOffer({ change: back, accountHome: null, drawn: [], dismissed: [], at: AT }),
    ).toBeNull();
    expect(
      homeOffer({ change: back, accountHome: LONDON, drawn: [], dismissed: [], at: AT }),
    ).toBeNull();
  });

  it("with no Google zone, or an invalid one, offers the trip's home", () => {
    expect(offer({ prev: LONDON, next: PARIS }, null)).toBe(LONDON);
    expect(offer({ prev: LONDON, next: PARIS }, "Not/AZone")).toBe(LONDON);
    expect(offer({ prev: PARIS, next: NEW_YORK, home: LONDON }, "Not/AZone")).toBe(LONDON);
  });

  it("with two Google accounts on different zones, the first account's wins", () => {
    const home = accountHomeZone(
      [
        { id: "gcal:a@x", provider: "google" },
        { id: "gcal:b@x", provider: "google" },
      ],
      [
        { source_id: "gcal:b@x", is_primary: true, time_zone: TOKYO },
        { source_id: "gcal:a@x", is_primary: true, time_zone: LONDON },
      ],
    );
    expect(offer({ prev: NEW_YORK, next: PARIS }, home)).toBe(LONDON);
  });

  it("the Google zone wins over the trip's home", () => {
    expect(offer({ prev: PARIS, next: NEW_YORK, home: TOKYO }, LONDON)).toBe(LONDON);
  });

  it("offers nothing with no change, or a change to the same clocks", () => {
    expect(offer(null, LONDON)).toBeNull();
    expect(offer({ prev: PARIS, next: BERLIN }, null)).toBeNull();
  });

  it("offers nothing when a column already keeps home's clocks", () => {
    expect(offer({ prev: LONDON, next: PARIS }, LONDON, [LONDON])).toBeNull();
    expect(offer({ prev: LONDON, next: PARIS }, LONDON, [TOKYO, "Europe/Lisbon"])).toBeNull();
  });

  it("offers nothing for a pair answered No thanks, and again for another pair", () => {
    const no = [homeOfferKey(LONDON, PARIS)];
    expect(offer({ prev: LONDON, next: PARIS }, LONDON, [], no)).toBeNull();
    expect(offer({ prev: PARIS, next: NEW_YORK }, LONDON, [], no)).toBe(LONDON);
  });

  it("says where the computer moved and what it would keep", () => {
    expect(homeOfferText(PARIS, LONDON)).toBe(
      "This computer moved to Paris time. Keep London time as an extra column?",
    );
    expect(homeOfferText(NEW_YORK, "America/Los_Angeles")).toBe(
      "This computer moved to New York time. Keep Los Angeles time as an extra column?",
    );
  });
});

// A whole trip, move by move, as the windows run it: each move's change from the last zone seen
// and the stored trip home, the trip home kept or cleared after it, and the offer it makes.
describe("a trip, move by move", () => {
  /** Each stop is a zone, or a zone and the day the computer got there (day 0 when not given). */
  function trip(stops: (string | [string, number])[], accountHome: string | null, answer?: "no") {
    let last: string | null = null;
    let stored: TripHome | null = null;
    const dismissed: string[] = [];
    const offers: (string | null)[] = [];
    const homes: (string | null)[] = [];
    for (const stop of stops) {
      const [zone, day] = typeof stop === "string" ? [stop, 0] : stop;
      const at = new Date(AT.getTime() + day * 86_400_000);
      const live = liveTripHome(stored, at.getTime());
      const step = zoneChangeStep(last, zone, false, live?.zone ?? null, at);
      stored = step && step !== "clear" ? tripHomeAfter(step, live, at) : live;
      if (step && step !== "clear") {
        const home = homeOffer({
          change: step,
          accountHome,
          drawn: drawnColumns([], zone),
          dismissed,
          at: AT,
        });
        offers.push(home);
        if (home && answer === "no") dismissed.push(homeOfferKey(home, zone));
      }
      homes.push(stored?.zone ?? null);
      last = zone;
    }
    return { offers, homes };
  }

  it("Outlook only: London, Paris, New York offers London twice, and nothing on the way home", () => {
    const { offers, homes } = trip([LONDON, PARIS, NEW_YORK, LONDON], null);
    expect(offers).toEqual([LONDON, LONDON, null]);
    expect(homes).toEqual([null, LONDON, LONDON, null]);
  });

  it("Google home London: the same trip offers London, London, then nothing", () => {
    const { offers, homes } = trip([LONDON, PARIS, NEW_YORK, LONDON], LONDON);
    expect(offers).toEqual([LONDON, LONDON, null]);
    expect(homes).toEqual([null, LONDON, LONDON, null]);
  });

  it("Google home London, living in Paris: a trip to New York and back offers London both ways", () => {
    // Google's zone wins whenever it is valid; only London's clocks are home.
    const { offers } = trip([PARIS, NEW_YORK, PARIS], LONDON);
    expect(offers).toEqual([LONDON, LONDON]);
  });

  it("a trip home lapses after 60 days: someone who moved to Paris is offered Paris next", () => {
    // London to Paris on day 0; to New York on day 59 is still the same trip.
    expect(trip([LONDON, PARIS, [NEW_YORK, 59]], null).offers).toEqual([LONDON, LONDON]);
    // On day 60 the trip was a move: home is the zone just left, and a new trip starts from it.
    const moved = trip([LONDON, PARIS, [NEW_YORK, 60], [PARIS, 61]], null);
    expect(moved.offers).toEqual([LONDON, PARIS, null]);
    expect(moved.homes).toEqual([null, LONDON, PARIS, null]);
  });

  it("counts the 60 days from the trip's first move, not its latest hop", () => {
    const { offers } = trip([LONDON, PARIS, [NEW_YORK, 30], [TOKYO, 61]], null);
    expect(offers).toEqual([LONDON, LONDON, NEW_YORK]);
  });

  it("a declined offer still keeps the trip home for the next hop", () => {
    const { offers, homes } = trip([LONDON, PARIS, NEW_YORK], null, "no");
    // No thanks for (London, Paris) silences that pair only: New York still offers London.
    expect(offers).toEqual([LONDON, LONDON]);
    expect(homes).toEqual([null, LONDON, LONDON]);
  });
});

describe("No thanks, remembered", () => {
  it("keeps each pair once, the newest last, at most 50", () => {
    addHomeOfferDismissed(homeOfferKey(LONDON, PARIS));
    addHomeOfferDismissed(homeOfferKey(LONDON, TOKYO));
    addHomeOfferDismissed(homeOfferKey(LONDON, PARIS));
    expect(readHomeOfferDismissed()).toEqual([
      homeOfferKey(LONDON, TOKYO),
      homeOfferKey(LONDON, PARIS),
    ]);
    for (let i = 0; i < 60; i++) addHomeOfferDismissed(`k${i}`);
    const kept = readHomeOfferDismissed();
    expect(kept).toHaveLength(50);
    expect(kept[kept.length - 1]).toBe("k59");
  });

  it("reads junk as nothing answered", () => {
    localStorage.setItem(HOME_OFFER_DISMISSED_KEY, "{");
    expect(readHomeOfferDismissed()).toEqual([]);
    localStorage.setItem(HOME_OFFER_DISMISSED_KEY, JSON.stringify([1, "a"]));
    expect(readHomeOfferDismissed()).toEqual(["a"]);
  });
});
