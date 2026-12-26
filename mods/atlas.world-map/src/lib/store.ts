// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page knows: what PM can draw the map from, what the person chose to show, where the map is,
// and what is missing from the part in view. PM's events and the person's presses come in here; the page
// (components/) draws the state and nothing else.

import type { HostEvent, ModHost } from "../../../../src/kit/host";
import { TileDesk, type Clock } from "../map/tiles";
import { FIRST_VIEW, clipBounds, readView, squaresIn, type View } from "../map/view";
import { Keeper } from "./keep";
import { mapStatus, mapTile, openMapData, PmError, type Bounds, type MapStatus } from "./pm";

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

export interface MapState {
  /** What was stored has been read, so the map may start. */
  isReady: boolean;
  /** Null until PM has said. */
  status: MapStatus | null;
  /** Why PM couldn't say, the last time it was asked. */
  statusProblem: PmError | null;
  /** PM's "Map data" window didn't open, the last time it was asked for. */
  windowProblem: PmError | null;
  /** Why the last square that failed did. */
  drawProblem: PmError | null;
  view: View;
  showAreas: boolean;
  missing: Missing;
  /** Whether PM has any of the map to give, also a coarser part than the one in view. Null until it was
   *  asked for some, and as it was before while a change is being looked into. */
  hasPieces: boolean | null;
  /** The person said that they want to download an area, and hasn't got one yet. */
  wantsArea: boolean;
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
  isUndecided(status) && hasPieces === false && !wantsArea;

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
      bytes,
      maxZoom,
      bounds,
    ]),
  ]);

const pmError = (error: unknown): PmError =>
  error instanceof PmError ? error : new PmError("PM didn't answer.");

export class MapStore {
  readonly desk: TileDesk;
  private readonly host: ModHost;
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
    showAreas: true,
    missing: NOTHING_MISSING,
    hasPieces: null,
    wantsArea: false,
    round: 0,
  };
  private isAsking = false;
  private askAgain = false;

  constructor(host: ModHost, clock: Clock) {
    this.host = host;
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
    const asked = this.refresh();
    const [view, settings] = await Promise.all([
      this.viewKeeper.read(),
      this.settingsKeeper.read(),
    ]);
    const showAreas = (settings as { showAreas?: unknown } | null)?.showAreas !== false;
    this.set({ isReady: true, view: readView(view) ?? FIRST_VIEW, showAreas });
    await asked;
  }

  private hear({ name, missed }: HostEvent): void {
    const isAboutTheMap = name === "map.changed" || name === "grants.changed";
    // PM dropped events before this one: any of them may have been about the map.
    if (isAboutTheMap || missed !== undefined) void this.refresh();
    if (name === "lifecycle.suspend") {
      // PM waits for this before it takes the page down.
      void Promise.all([this.viewKeeper.flush(), this.settingsKeeper.flush()]).then(() =>
        this.host.flushed(),
      );
    }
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

  private take(status: MapStatus): void {
    const before = this.state.status;
    const isNew = before === null || sourcesOf(before) !== sourcesOf(status);
    this.desk.setComingIn(status.areas.some(({ state }) => state === "downloading"));
    if (isNew) this.desk.forget();
    this.desk.open();
    this.set({
      status,
      statusProblem: null,
      // There is an area now, or the map is streamed after all.
      wantsArea: this.state.wantsArea && isUndecided(status),
      ...(isNew ? { missing: NOTHING_MISSING, drawProblem: null, windowProblem: null } : {}),
      // The first time the map asks by itself.
      ...(isNew && before !== null ? { round: this.state.round + 1 } : {}),
    });
  }

  /** The map came to rest at `view`. */
  moved(view: View): void {
    const { lng, lat, zoom, bearing } = this.state.view;
    if (view.lng === lng && view.lat === lat && view.zoom === zoom && view.bearing === bearing)
      return;
    // Whoever looks on is done with a window that didn't open: the line is free for the map again.
    this.set({ view, windowProblem: null });
    this.viewKeeper.put(view);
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

  setShowAreas(showAreas: boolean): void {
    this.set({ showAreas });
    this.settingsKeeper.put({ showAreas });
  }

  /** The person would rather have an area on this computer: from here on the map is there to find it on. */
  wantArea(bounds?: Bounds): void {
    this.set({ wantsArea: true });
    void this.openWindow(bounds);
  }

  /** Open PM's "Map data" window, on the part of the world in `bounds` when given. */
  async openWindow(bounds?: Bounds): Promise<void> {
    // The old line goes first, so that the same words a second time are seen, and read out, as new.
    this.set({ windowProblem: null });
    try {
      await openMapData(bounds && clipBounds(bounds));
    } catch (error) {
      this.set({ windowProblem: pmError(error) });
    }
  }

  /** Try whatever failed once more. A window that didn't open is the person's to open again. */
  retry(): void {
    if (this.state.statusProblem || this.state.windowProblem) {
      this.set({ statusProblem: null, windowProblem: null });
      void this.refresh();
    } else {
      this.set({ round: this.state.round + 1, missing: NOTHING_MISSING, drawProblem: null });
    }
  }
}
