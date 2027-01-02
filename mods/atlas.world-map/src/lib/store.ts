// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page knows: what PM can draw the map from, what the person chose to show, where the map is,
// what is missing from the part in view, and whose places are on it. PM's events and the person's presses
// come in here; the page (components/) draws the state and nothing else.
//
// People are asked for only while the person has them shown. What PM says about them is never stored, and
// goes when they are turned off; then PM is told that nobody is shown any more. From the first time they are
// asked for until the tab is opened again, the place of the map is stored as a town and no closer: the map may
// have been taken to somebody's door.
//
// Where the person was and flew (travels.ts), and their own places, are held to all of that too: they show where the
// person lives as well as an address does. "Private" here is any of the three.

import type { HostEvent, ModHost } from "../../../../src/kit/host";
import { TileDesk, type Clock } from "../map/tiles";
import { FIRST_VIEW, clipBounds, readView, squaresIn, townView, type View } from "../map/view";
import { Keeper } from "./keep";
import { findSpot, KINDS, Numbering, readPlaces, type Kind, type Spot } from "./people";
import { PLACES_MOST, fromStored, toStored, withFound, type SavedPlace } from "./saved";
import {
  getStored,
  mapLayers,
  mapStatus,
  mapTile,
  nothingPrivate,
  openMapData,
  openPerson,
  ownPlaces,
  PmError,
  replaceStored,
  readShowPlace,
  TOWN_ZOOM,
  type Bounds,
  type MapStatus,
  type OwnPlace,
  type PlaceKey,
  type SharedLayer,
} from "./pm";
import { say } from "../../../../src/kit/lib/words";

/** How long the map must rest before its place is stored. */
export const VIEW_SAVE_MS = 800;

/** What the part in view lacks. */
export interface Missing {
  /** It isn't on this computer, and PM isn't streaming. */
  unavailable: "none" | "some" | "all";
  /** PM won't stream this close now. */
  held: boolean;
  /** Asked for twice, and failed. */
  failed: boolean;
}

export const NOTHING_MISSING: Missing = { unavailable: "none", held: false, failed: false };

/** One of PM's own windows didn't open. */
export interface WindowProblem {
  window: "data" | "person";
  error: PmError;
}

/** How the map is drawn: as a fuller street map, or in PM's own colours. */
export type Look = "streets" | "pm";

/** What the person chose to show. This is what is stored under "settings", and nothing about anyone. */
export interface Shown {
  look: Look;
  showAreas: boolean;
  showPeople: boolean;
  /** The ways the person flew, as lines. */
  showRoutes: boolean;
  /** Where they were, the warmer the more often. */
  showSpots: boolean;
  /** Their own places: home, work, and what else they told PM. */
  showOwn: boolean;
  /** The places they saved in Google Maps. */
  showSaved: boolean;
  /** The kinds of place that are left out while people are shown. */
  hidden: readonly Kind[];
}

/** What only the person's own eyes are for. */
type Private = Pick<Shown, "showPeople" | "showRoutes" | "showSpots" | "showOwn">;

export const showsTravels = ({
  showRoutes,
  showSpots,
}: Pick<Private, "showRoutes" | "showSpots">): boolean => showRoutes || showSpots;
const isPrivate = (shown: Private): boolean =>
  shown.showPeople || shown.showOwn || showsTravels(shown);

/** All that is private is off the first time, and stays so until the person turns it on. */
export const FIRST_SHOWN: Shown = {
  look: "streets",
  ...{ showAreas: true, showPeople: false, showRoutes: false, showSpots: false },
  ...{ showOwn: false, showSaved: false, hidden: [] },
};

function readShown(raw: unknown): Shown {
  const { look, showAreas, showPeople, showRoutes, showSpots, showOwn, showSaved, hidden } = (raw ??
    {}) as Record<string, unknown>;
  return {
    // Before 1.8 "plain" was written for everyone who changed anything, so it isn't taken for a choice.
    look: look === "pm" ? "pm" : "streets",
    showAreas: showAreas !== false,
    showPeople: showPeople === true,
    showRoutes: showRoutes === true,
    showSpots: showSpots === true,
    showOwn: showOwn === true,
    showSaved: showSaved === true,
    hidden: Array.isArray(hidden) ? KINDS.filter((kind) => hidden.includes(kind)) : [],
  };
}

/** A press of "Show on map" beside an address on somebody's record in PM. */
export interface Asked extends PlaceKey {
  /** Another one for each press. */
  press: number;
}

export interface MapState extends Shown {
  /** What was stored has been read, so the map may start. */
  isReady: boolean;
  /** Null until PM has said. */
  status: MapStatus | null;
  /** Why PM couldn't say, the last time it was asked. */
  statusProblem: PmError | null;
  /** One of PM's own windows didn't open, the last time one was asked for. */
  windowProblem: WindowProblem | null;
  /** Why the last square that failed did. */
  drawProblem: PmError | null;
  view: View;
  missing: Missing;
  /** Whether PM has any of the map to give, also a coarser part than the one in view. Null until it was
   *  asked for some, and as it was before while a change is being looked into. */
  hasPieces: boolean | null;
  /** The person said that they want to download an area, `only` that or streaming `too`, and hasn't got one
   *  yet. */
  wantsArea: "only" | "too" | null;
  /** Everyone's places, in the order of the list. Null while they are off, and until PM has said. */
  spots: readonly Spot[] | null;
  /** Why PM couldn't say, the last time it was asked. */
  peopleProblem: PmError | null;
  /** Where the person was and flew, by each mod that says. Null while neither is shown, and until PM has said. */
  travels: readonly SharedLayer[] | null;
  /** Why PM couldn't say, the last time it was asked. */
  travelsProblem: PmError | null;
  /** The one year of them that is shown, or null for all. */
  year: number | null;
  /** Their own places, in PM's order. Null while they are off, and until PM has said. */
  own: readonly OwnPlace[] | null;
  /** Why PM couldn't say, the last time it was asked. */
  ownProblem: PmError | null;
  /** The places they saved in Google Maps, as they were last brought in. */
  saved: readonly SavedPlace[];
  /** The one list of them that is shown, or null for all. */
  savedList: string | null;
  /** The place the person asked PM to show here, until it is in front of them, has turned out to be gone, or
   *  they went on to something else. */
  asked: Asked | null;
  /** Goes up when what is on the map must be asked for again. */
  round: number;
}

/** The areas that are on this computer, in whole or in part: one that is being downloaded too, its
 *  furthest-away squares first. */
export const downloaded = (status: MapStatus) =>
  status.areas.filter(({ state }) => state !== "missing");

/** There is somewhere to have more of the map from. What PM kept while it streamed is drawn without it. */
export const hasSource = (status: MapStatus): boolean =>
  status.streaming || downloaded(status).length > 0;

/** The person has the choice still to make: there is nothing but the outline, nor will there be. */
export const mustChoose = ({ status, hasPieces, wantsArea }: MapState): boolean =>
  isUndecided(status) && hasPieces === false && wantsArea !== "only";

/** Neither streaming nor any area, one that can't be found included. */
export const isUndecided = (status: MapStatus | null): status is MapStatus =>
  status !== null && !status.streaming && status.areas.length === 0;

/** What the answers to the map's questions depend on, to tell whether a new status changes any. */
const sourcesOf = (status: MapStatus): string =>
  JSON.stringify([
    status.streaming && status.streamMaxZoom,
    downloaded(status).map(({ id, state, bytes, maxZoom, bounds }) => [
      id,
      state,
      // While it comes in it grows from one status to the next, and what isn't here is asked for again anyway.
      state !== "downloading" && bytes,
      maxZoom,
      bounds,
    ]),
  ]);

const isSameView = (a: View, b: View): boolean =>
  a.lng === b.lng && a.lat === b.lat && a.zoom === b.zoom && a.bearing === b.bearing;

const pmError = (error: unknown): PmError =>
  error instanceof PmError ? error : new PmError(say("PM didn't answer."));

export class MapStore {
  readonly desk: TileDesk;
  private readonly host: ModHost;
  private readonly clock: Clock;
  private readonly viewKeeper: Keeper;
  private readonly settingsKeeper: Keeper;
  private readonly listeners = new Set<() => void>();
  private state: MapState = {
    isReady: false,
    status: null,
    statusProblem: null,
    windowProblem: null,
    drawProblem: null,
    view: FIRST_VIEW,
    ...FIRST_SHOWN,
    missing: NOTHING_MISSING,
    hasPieces: null,
    wantsArea: null,
    spots: null,
    peopleProblem: null,
    travels: null,
    travelsProblem: null,
    year: null,
    own: null,
    ownProblem: null,
    saved: [],
    savedList: null,
    asked: null,
    round: 0,
  };
  private isAsking = false;
  private askAgain = false;
  private presses = 0;
  private readonly numbering = new Numbering();
  private isAskingPeople = false;
  private askPeopleAgain = false;
  /** What PM said about the person's travels isn't all there is to know any more. */
  private hasOldTravels = true;
  /** The same of their own places. */
  private hasOldOwn = true;
  /** This page has asked for something private, so the map may have been anywhere. */
  private hasBeenPrivate = false;
  /** PM takes it that this mod shows something private. It remembers that from one time the tab is open to the next. */
  private isMarked = false;
  /** PM has answered about something private since the first of it was turned on, so it goes by that now. */
  private isNoted = false;
  /** PM was told that nothing private is shown any more, so what it held back is worth asking for again. */
  private isFreed = false;
  /** The start goes on to the map: PM has answered about something private once, or nobody wants any of it any
   *  more. */
  private goOn: () => void = () => {};

  constructor(host: ModHost, clock: Clock) {
    this.host = host;
    this.clock = clock;
    this.desk = new TileDesk(mapTile, clock);
    this.viewKeeper = new Keeper("view", clock, VIEW_SAVE_MS);
    this.settingsKeeper = new Keeper("settings", clock);
  }

  readonly get = (): MapState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(change: Partial<MapState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of [...this.listeners]) listener();
  }

  /** Hear PM's events, read what was stored, and ask what there is to draw from. */
  async start(): Promise<void> {
    this.host.onEvent((event) => this.hear(event));
    const [view, settings, saved] = await Promise.all([
      this.viewKeeper.read(),
      this.settingsKeeper.read(),
      getStored("saved").catch(() => null),
    ]);
    this.set({ saved: fromStored(saved) });
    this.set({ isReady: true, view: readView(view) ?? FIRST_VIEW, ...readShown(settings) });
    // Pressed before this tab was open: PM said so as soon as the page could hear it.
    if (this.state.asked && !this.state.showPeople) this.choose({ showPeople: true });
    // PM holds streets back from the start when people or travels were shown the last time. If it doesn't know
    // that any more, it does once they are asked for: so they come first, and nothing closer than a town is
    // fetched before that.
    if (isPrivate(this.state)) {
      const hasAnswer = new Promise<void>((done) => (this.goOn = done));
      void this.refreshPeople();
      await hasAnswer;
    } else {
      // PM may have said already that it holds streets back, before it was known that nothing private is shown.
      void this.refreshPeople();
    }
    await this.refresh();
  }

  private hear({ name, payload, missed }: HostEvent): void {
    // PM dropped events before this one: any of them may have been one of these.
    const isAnything = missed !== undefined || name === "grants.changed";
    // The lists that people are placed by have a credit, which is in what PM says about the map.
    if (isAnything || name === "map.changed" || name === "people.changed") void this.refresh();
    if (isAnything) this.hasOldTravels = true;
    if (isAnything || name === "places.changed") this.hasOldOwn = true;
    if (
      isAnything ||
      name === "people.changed" ||
      (name === "places.changed" && this.state.showOwn)
    )
      void this.refreshPeople();
    if (name === "map.showPlace") {
      const place = readShowPlace(payload);
      if (place) this.show(place);
    }
    if (name === "lifecycle.suspend") {
      // PM waits for this before it takes the page down.
      void Promise.all([this.viewKeeper.flush(), this.settingsKeeper.flush()]).then(() =>
        this.host.flushed(),
      );
    }
  }

  /** "Show on map" was pressed on somebody's record. It asks for people to be shown, and for this place. */
  private show(place: PlaceKey): void {
    this.presses += 1;
    this.set({ asked: { ...place, press: this.presses } });
    // Whether people are shown isn't known yet. The start goes on from here.
    if (!this.state.isReady) return;
    if (!this.state.showPeople) this.setShowPeople(true);
    else if (this.state.spots && findSpot(this.state.spots, place)) this.reveal();
    // It may be new, and PM will say so.
    else void this.refreshPeople();
  }

  /** Now that everyone is known: show the kind of place that was asked for, also if that was turned off. One that
   *  isn't there has gone since, or its person has, and the map is simply open. */
  private reveal(): void {
    const { asked, spots, hidden } = this.state;
    if (!asked || !spots) return;
    const spot = findSpot(spots, asked);
    if (!spot) this.doneAsking();
    else if (hidden.includes(spot.group)) this.setKindShown(spot.group, true);
  }

  /** What was asked for is in front of the person now, or they went on to something else. */
  doneAsking(): void {
    if (this.state.asked) this.set({ asked: null });
  }

  /** Ask PM what there is to draw from. Asked again while the answer is on its way, it asks once more. */
  private async refresh(): Promise<void> {
    this.askAgain = true;
    if (this.isAsking) return;
    this.isAsking = true;
    while (this.askAgain) {
      this.askAgain = false;
      try {
        this.take(await mapStatus());
      } catch (error) {
        this.set({ statusProblem: pmError(error) });
      }
    }
    this.isAsking = false;
  }

  private stillWants(status: MapStatus): MapState["wantsArea"] {
    const { wantsArea } = this.state;
    const isMet = wantsArea === "only" ? !isUndecided(status) : status.areas.length > 0;
    return isMet ? null : wantsArea;
  }

  private take(status: MapStatus): void {
    const before = this.state.status;
    // Turned on and off again at once, people leave no trace in what PM says, but their squares were held back.
    const isFreed = this.isFreed && this.desk.hasHeld;
    this.isFreed = false;
    const isNew = before === null || isFreed || sourcesOf(before) !== sourcesOf(status);
    this.desk.setComingIn(status.areas.some(({ state }) => state === "downloading"));
    if (isNew) this.desk.forget();
    this.desk.open();
    this.set({
      status,
      statusProblem: null,
      // There is an area now, or the map is streamed after all.
      wantsArea: this.stillWants(status),
      ...(isNew ? { missing: NOTHING_MISSING, drawProblem: null, windowProblem: null } : {}),
      // The first time the map asks by itself.
      ...(isNew && before !== null ? { round: this.state.round + 1 } : {}),
    });
    if (status.streamMaxZoom !== TOWN_ZOOM) return;
    this.isMarked = true;
    // Nothing private is shown, and PM doesn't know. It is told once: more often is no use by itself.
    if (before?.streamMaxZoom !== TOWN_ZOOM && !isPrivate(this.state)) void this.refreshPeople();
  }

  /** Ask PM whose places there are, from the start, and replace all of them, and where the person was, unless
   *  that is known; or, once nothing private is to be shown, say so to PM. One thing at a time: PM goes by the last it heard, and two calls at once can end either way. Asked
   *  again meanwhile, it starts over. */
  private async refreshPeople(): Promise<void> {
    // Whether they are to be shown isn't known yet. The start sees to it.
    if (!this.state.isReady) return;
    this.askPeopleAgain = true;
    if (this.isAskingPeople) return;
    this.isAskingPeople = true;
    while (this.askPeopleAgain) {
      this.askPeopleAgain = false;
      if (!isPrivate(this.state)) {
        await this.sayDone();
        continue;
      }
      if (showsTravels(this.state) && this.hasOldTravels) await this.askTravels();
      if (this.state.showOwn && this.hasOldOwn) await this.askOwn();
      if (this.state.showPeople) await this.askPeople();
      // Also when PM could answer neither.
      if (!this.askPeopleAgain) this.goOn();
    }
    this.isAskingPeople = false;
  }

  /** Something private is about to be asked for: PM marks this mod by that. */
  private mark(): void {
    this.isMarked = true;
    if (this.hasBeenPrivate) return;
    this.hasBeenPrivate = true;
    // The view that is stored by now, or is about to be, may be of somebody's door.
    const town = townView(this.state.view);
    if (!isSameView(town, this.state.view)) this.viewKeeper.put(town);
  }

  /** PM has answered about something private, so it goes by that from now on. */
  private noted(): void {
    if (!this.isNoted) {
      this.isNoted = true;
      // How close it streams from now on, it says when it is asked. At the start it still has to be.
      if (this.state.status) void this.refresh();
    }
    this.goOn();
  }

  private async askTravels(): Promise<void> {
    this.mark();
    this.hasOldTravels = false;
    try {
      const travels = await mapLayers();
      if (!showsTravels(this.state)) return;
      this.set({ travels, travelsProblem: null });
      this.noted();
    } catch (error) {
      if (!showsTravels(this.state)) return;
      this.hasOldTravels = true;
      this.set({ travels: null, travelsProblem: pmError(error) });
    }
  }

  private async askOwn(): Promise<void> {
    this.mark();
    this.hasOldOwn = false;
    try {
      const own = await ownPlaces();
      if (!this.state.showOwn) return;
      this.set({ own, ownProblem: null });
      this.noted();
    } catch (error) {
      if (!this.state.showOwn) return;
      this.hasOldOwn = true;
      this.set({ own: null, ownProblem: pmError(error) });
    }
  }

  private async askPeople(): Promise<void> {
    const isWanted = () => this.state.showPeople && !this.askPeopleAgain;
    this.mark();
    try {
      const places = await readPlaces(isWanted, this.clock, () => this.noted());
      if (places) {
        this.set({ spots: this.numbering.give(places), peopleProblem: null });
        this.reveal();
      }
    } catch (error) {
      // Somebody in the last answer may be gone by now: nobody is shown rather than them.
      if (isWanted()) this.set({ spots: null, peopleProblem: pmError(error) });
    }
  }

  /** Nothing private is shown any more, so PM may stream streets again. If it can't be told, it goes on holding them
   *  back until the person tries again. */
  private async sayDone(): Promise<void> {
    if (!this.isMarked) return;
    // PM looks at the rule only once it has seen that it doesn't have the square: one that is on its way now
    // would still be streamed.
    await this.desk.noneCloser(TOWN_ZOOM);
    if (isPrivate(this.state)) return;
    try {
      await nothingPrivate();
    } catch {
      // Too little is streamed then, never too much.
      return;
    }
    this.isMarked = false;
    this.isFreed = true;
    void this.refresh();
  }

  /** The map came to rest at `view`. */
  moved(view: View): void {
    if (isSameView(view, this.state.view)) return;
    // Whoever looks on is done with a window that didn't open: the line is free for the map again.
    this.set({ view, windowProblem: null });
    this.viewKeeper.put(this.hasBeenPrivate ? townView(view) : view);
  }

  /** Something in `bounds` is final, or all of it is: see what is missing. `zoom` is the map's own, to the
   *  last digit: a hair under a whole step it still draws the squares of the step before. */
  settled(bounds: Bounds, zoom: number): void {
    if (!this.state.status) return;
    const outcomes = squaresIn(bounds, zoom)
      .map((id) => this.desk.outcome(id))
      .filter((outcome) => outcome !== undefined);
    const absent = outcomes.filter((outcome) => outcome === "unavailable").length;
    const missing: Missing = {
      unavailable: absent === 0 ? "none" : absent === outcomes.length ? "all" : "some",
      held: outcomes.includes("held"),
      failed: outcomes.includes("failed"),
    };
    const hasPieces =
      this.desk.hasGiven || (outcomes.length > 0 ? absent === 0 : this.state.hasPieces);
    const now = this.state.missing;
    if (
      hasPieces === this.state.hasPieces &&
      missing.unavailable === now.unavailable &&
      missing.held === now.held &&
      missing.failed === now.failed
    ) {
      return;
    }
    this.set({ missing, hasPieces, drawProblem: missing.failed ? this.desk.lastFailure : null });
  }

  private choose(change: Partial<Shown>): void {
    this.set(change);
    const { look, showAreas, showPeople, showRoutes, showSpots, showOwn, showSaved, hidden } =
      this.state;
    const shown: Shown = {
      look,
      showAreas,
      showPeople,
      showRoutes,
      showSpots,
      showOwn,
      showSaved,
      hidden: [...hidden],
    };
    this.settingsKeeper.put(shown);
  }

  setLook(look: Look): void {
    this.choose({ look });
  }

  setShowAreas(showAreas: boolean): void {
    this.choose({ showAreas });
  }

  /** The last status can be gone by while something private is shown. PM is asked for a new one as soon as it has answered
   *  about it; while one is on its way, or when it failed, the last is only what was. */
  private get isStatusKnown(): boolean {
    const { status, statusProblem } = this.state;
    return status !== null && statusProblem === null && this.isNoted && !this.isAsking;
  }

  /** Whether PM streams no streets because something private is shown. As long as that isn't known, it counts as so. */
  get isTownOnly(): boolean {
    const { status } = this.state;
    return isPrivate(this.state) && (!this.isStatusKnown || status?.streamMaxZoom === TOWN_ZOOM);
  }

  /** Whether turning this on or off leaves nothing private on the map that was there. */
  endsPrivate(change: Partial<Private>): boolean {
    return isPrivate(this.state) && !isPrivate({ ...this.state, ...change });
  }

  /** Whether PM would stream any of this part as soon as nothing private is shown any more, but not before. It may
   *  be the street somebody lives in: so the map goes back to the town first. */
  isHeldBack(bounds?: Bounds): boolean {
    const { status, view } = this.state;
    if (Math.floor(view.zoom) <= TOWN_ZOOM) return false;
    const outcomes = bounds
      ? squaresIn(bounds, view.zoom).map((id) => this.desk.outcome(id))
      : [undefined];
    if (outcomes.includes("held")) return true;
    if (!this.isTownOnly || (this.isStatusKnown && status?.streaming === false)) return false;
    // One that wasn't asked for yet, or failed, would be asked for a moment later.
    return outcomes.some((outcome) => outcome !== "data" && outcome !== "empty");
  }

  /** The map went back to the town, or isn't drawn and will start there. The drawing library lets go of the
   *  streets only when it next draws, and may ask for them anew before that: so nothing closer is asked for until
   *  the map goes there again. */
  leaveStreets(): void {
    this.desk.limit(TOWN_ZOOM);
    this.moved({ ...this.state.view, zoom: Math.min(this.state.view.zoom, TOWN_ZOOM) });
  }

  /** The map is this many whole steps in now, and asks for what is there next. */
  stepped(step: number): void {
    if (step > TOWN_ZOOM) this.desk.limit(Infinity);
  }

  /** Show the people, or let go of all that is known of them. */
  setShowPeople(showPeople: boolean): void {
    this.setPrivate({ showPeople });
    this.set({ spots: null, peopleProblem: null });
    this.numbering.forget();
    if (!showPeople) this.doneAsking();
    void this.refreshPeople();
  }

  /** Show the ways they flew or where they were. With neither, let go of all that is known of it. */
  setShowTravels(change: Partial<Pick<Shown, "showRoutes" | "showSpots">>): void {
    const did = showsTravels(this.state);
    this.setPrivate(change);
    if (did === showsTravels(this.state)) return;
    this.hasOldTravels = true;
    this.set({ travels: null, travelsProblem: null, year: null });
    void this.refreshPeople();
  }

  /** Show the person's own places, or let go of them. */
  setShowOwn(showOwn: boolean): void {
    this.setPrivate({ showOwn });
    this.hasOldOwn = true;
    this.set({ own: null, ownProblem: null });
    void this.refreshPeople();
  }

  private setPrivate(change: Partial<Private>): void {
    const did = isPrivate(this.state);
    this.choose(change);
    const does = isPrivate(this.state);
    if (!did || !does) this.isNoted = false;
    if (does) return;
    // What was held back for it isn't any more, a moment from now.
    this.set({ missing: { ...this.state.missing, held: false } });
    this.goOn();
  }

  /** Show one year of their travels, or all of them. */
  setYear(year: number | null): void {
    this.set({ year });
  }

  setShowSaved(showSaved: boolean): void {
    this.choose({ showSaved });
  }

  /** Show one list of the saved places, or all of them. */
  setSavedList(savedList: string | null): void {
    this.set({ savedList });
  }

  /** Keep the places that were found in an export, and show them: how many were too many. It throws when PM
   *  doesn't keep them. */
  async addSaved(found: readonly SavedPlace[]): Promise<number> {
    const all = withFound(this.state.saved, found);
    const saved = all.slice(0, PLACES_MOST);
    await replaceStored("saved", toStored(saved));
    this.set({ saved, savedList: null });
    this.setShowSaved(true);
    return all.length - saved.length;
  }

  /** Forget all of them. It throws as above. */
  async removeSaved(): Promise<void> {
    await replaceStored("saved", null);
    this.set({ saved: [], savedList: null });
    this.setShowSaved(false);
  }

  setKindShown(kind: Kind, isShown: boolean): void {
    const { asked, spots, hidden } = this.state;
    if (!isShown && asked && spots && findSpot(spots, asked)?.group === kind) this.doneAsking();
    this.choose({ hidden: KINDS.filter((k) => (k === kind ? !isShown : hidden.includes(k))) });
  }

  /** The person would rather have an area on this computer: from here on the map is there to find it on. */
  wantArea(bounds?: Bounds): void {
    this.set({ wantsArea: "only" });
    void this.openWindow(bounds);
  }

  /** The person wants the map streamed, and an area on this computer besides. Streaming comes first, since that
   *  is what they find their way to the area on. */
  wantBoth(): void {
    this.set({ wantsArea: "too" });
    void this.openWindow();
  }

  /** The person doesn't want an area after all, or not now. */
  leaveArea(): void {
    this.set({ wantsArea: null });
  }

  private async open(window: WindowProblem["window"], opening: () => Promise<void>): Promise<void> {
    // The old line goes first, so that the same words a second time are seen, and read out, as new.
    this.set({ windowProblem: null });
    try {
      await opening();
    } catch (error) {
      this.set({ windowProblem: { window, error: pmError(error) } });
    }
  }

  /** Open PM's "Map data" window, on the part of the world in `bounds` when given. */
  openWindow(bounds?: Bounds): Promise<void> {
    return this.open("data", () => openMapData(bounds && { bounds: clipBounds(bounds) }));
  }

  /** Open PM's "Map data" window at the postcodes, from somebody in that country. */
  openCountry(country: string): Promise<void> {
    return this.open("data", () => openMapData({ country }));
  }

  /** Open PM's People tab on somebody. */
  openPerson(person: string): Promise<void> {
    return this.open("person", () => openPerson(person));
  }

  /** Try whatever failed once more, the one the page speaks of first (notice.ts). A window that didn't open is
   *  the person's to open again. */
  retry(): void {
    const { statusProblem, windowProblem, missing, round } = this.state;
    const { peopleProblem, travelsProblem, ownProblem } = this.state;
    if (statusProblem || windowProblem) {
      this.set({ statusProblem: null, windowProblem: null });
      void this.refresh();
    } else if (peopleProblem || travelsProblem || ownProblem) {
      this.set({ peopleProblem: null, travelsProblem: null, ownProblem: null });
      void this.refreshPeople();
    } else {
      this.set({ round: round + 1, missing: NOTHING_MISSING, drawProblem: null });
      if (missing.held && !isPrivate(this.state)) {
        void this.refreshPeople();
        void this.refresh();
      }
    }
  }
}
