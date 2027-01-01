// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own buttons on the map: its data on one side, moving it on the other. In a window too small for
// everything they are the first to give way, and scroll.

import type { ReactNode } from "react";
import { Button, SegmentedControl, Select } from "../../../../src/kit";
import { showsTravels, type Look, type MapState, type MapStore } from "../lib/store";
import { listName, listsOf } from "../lib/saved";
import type { MapEngine } from "../map/engine";
import { yearsOf } from "../map/travels";
import { CLOSEST_ZOOM } from "../map/view";
import { MinusIcon, NorthIcon, PlusIcon } from "./icons";
import { Passing } from "./keyboard";
import { Switch } from "./Switch";
import { say } from "../../../../src/kit/lib/words";

/** A button at the end of its range says so, and keeps the keyboard where it is, as `disabled` wouldn't. */
const AT_END = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

const LOOKS = [
  { value: "streets", label: say("Street map") },
  { value: "pm", label: say("PM's colours") },
] as const;

/** A solid ground for a button that stands on the map. */
function OnMap({ children }: { children: ReactNode }) {
  return (
    <div className="wm-tool pointer-events-auto rounded-[var(--radius-sm)] bg-panel">
      {children}
    </div>
  );
}

/** The ways they flew and where they were, and which year of them. */
function Travels({
  state,
  onShow,
  onYear,
}: {
  state: MapState;
  onShow: (change: { showRoutes?: boolean; showSpots?: boolean }) => void;
  onYear: (year: number | null) => void;
}) {
  const { showRoutes, showSpots, travels, year } = state;
  const years = travels ? yearsOf(travels, state) : [];
  // The year they chose stays to be chosen, also while nothing of what is shown is in it.
  if (year !== null && !years.includes(year)) years.push(year);
  return (
    <OnMap>
      <div
        data-help="world-map-travels"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-0.5"
      >
        <Switch
          label={say("Plane routes")}
          checked={showRoutes}
          onChange={(on) => onShow({ showRoutes: on })}
        />
        <Switch
          label={say("Hotspots")}
          checked={showSpots}
          onChange={(on) => onShow({ showSpots: on })}
        />
        {showsTravels(state) && years.length > 1 && (
          <Select
            compact
            aria-label={say("Which year of your travels")}
            value={year ?? ""}
            onChange={(event) => onYear(event.target.value ? Number(event.target.value) : null)}
          >
            <option value="">{say("All years")}</option>
            {years.map((one) => (
              <option key={one} value={one}>
                {one}
              </option>
            ))}
          </Select>
        )}
      </div>
    </OnMap>
  );
}

/** The places they saved in Google Maps, and which list of them. Before there are any, the way to bring them in. */
function Saved({
  state: { saved, showSaved, savedList },
  store,
  onOpen,
}: {
  state: MapState;
  store: MapStore;
  onOpen: () => void;
}) {
  const lists = listsOf(saved);
  return (
    <OnMap>
      <div
        data-help="world-map-saved"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 has-[label]:px-2 has-[label]:py-0.5"
      >
        {saved.length > 0 && (
          <Switch
            label={say("Saved places")}
            checked={showSaved}
            onChange={(on) => store.setShowSaved(on)}
          />
        )}
        {showSaved && lists.length > 1 && (
          <Select
            compact
            aria-label={say("Which list of your saved places")}
            // A list's name can be anything, so each stands by its number.
            value={savedList === null ? "" : lists.indexOf(savedList)}
            onChange={({ target: { value } }) =>
              store.setSavedList(value === "" ? null : lists[Number(value)])
            }
          >
            <option value="">{say("All lists")}</option>
            {lists.map((list, n) => (
              <option key={list} value={n}>
                {listName(list)}
              </option>
            ))}
          </Select>
        )}
        <Button size={saved.length > 0 ? "xs" : "sm"} onClick={onOpen}>
          {saved.length > 0 ? say("Find one") : say("Saved places")}
        </Button>
      </div>
    </OnMap>
  );
}

export function MapButtons({
  state,
  store,
  engine,
  hasMap,
  hasEdges,
  isDrawn,
  isFurthest,
  onOpenPlain,
  onOpenHere,
  onShowPeople,
  onShowTravels,
  onShowOwn,
  onOpenSaved,
  onShowList,
}: {
  state: MapState;
  store: MapStore;
  engine: () => MapEngine | null;
  /** The person has chosen what the map is drawn from. */
  hasMap: boolean;
  /** Something of it is on this computer. */
  hasEdges: boolean;
  /** There is a map to move. */
  isDrawn: boolean;
  isFurthest: boolean;
  onOpenPlain: () => void;
  onOpenHere: () => void;
  onShowPeople: (on: boolean) => void;
  onShowTravels: (change: { showRoutes?: boolean; showSpots?: boolean }) => void;
  onShowOwn: (on: boolean) => void;
  /** Open the window with the saved places. */
  onOpenSaved: () => void;
  /** There while the list of people could be shown and isn't. */
  onShowList?: () => void;
}) {
  const { isReady, view, look, showAreas, showPeople, showOwn } = state;
  return (
    <div className="pm-scrollbars flex min-h-0 shrink-[4] items-start justify-between gap-2 overflow-y-auto p-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {hasMap && (
          <Passing engine={engine}>
            <OnMap>
              <Button size="sm" data-help="world-map-data" onClick={onOpenPlain}>
                {say("Map data")}
              </Button>
            </OnMap>
            <OnMap>
              <Button size="sm" data-help="world-map-data" onClick={onOpenHere}>
                {say("Download this area")}
              </Button>
            </OnMap>
          </Passing>
        )}
        {hasMap && (
          <Passing engine={engine}>
            <OnMap>
              {/* Both names stand on the map: in a list the one that isn't chosen is out of sight. */}
              <div data-help="world-map-look" className="flex">
                <SegmentedControl<Look>
                  ariaLabel={say("How the map looks")}
                  value={look}
                  options={LOOKS}
                  onChange={(chosen) => store.setLook(chosen)}
                />
              </div>
            </OnMap>
          </Passing>
        )}
        {hasEdges && (
          <Passing engine={engine}>
            <OnMap>
              <div className="px-2 py-0.5">
                <Switch
                  label={say("Show downloaded areas")}
                  checked={showAreas}
                  onChange={(on) => store.setShowAreas(on)}
                />
              </div>
            </OnMap>
          </Passing>
        )}
        {isReady && (
          <OnMap>
            <div data-help="world-map-people" className="px-2 py-0.5">
              <Switch label={say("Show people")} checked={showPeople} onChange={onShowPeople} />
            </div>
          </OnMap>
        )}
        {isReady && (
          <OnMap>
            <div data-help="world-map-own" className="px-2 py-0.5">
              <Switch label={say("Your places")} checked={showOwn} onChange={onShowOwn} />
            </div>
          </OnMap>
        )}
        {isReady && (
          <Travels state={state} onShow={onShowTravels} onYear={(year) => store.setYear(year)} />
        )}
        {isReady && <Saved state={state} store={store} onOpen={onOpenSaved} />}
        {onShowList && (
          <Passing engine={engine}>
            <OnMap>
              <Button size="sm" onClick={onShowList}>
                {say("Show list")}
              </Button>
            </OnMap>
          </Passing>
        )}
      </div>
      {isDrawn && (
        <Passing engine={engine}>
          <div
            role="group"
            aria-label={say("Move the map")}
            className="flex shrink-0 flex-col gap-1"
          >
            <OnMap>
              <Button
                size="sm"
                aria-label={say("Closer")}
                aria-disabled={view.zoom >= CLOSEST_ZOOM || undefined}
                className={AT_END}
                onClick={() => engine()?.zoom(1)}
              >
                <PlusIcon />
              </Button>
            </OnMap>
            <OnMap>
              <Button
                size="sm"
                aria-label={say("Further away")}
                aria-disabled={isFurthest || undefined}
                className={AT_END}
                onClick={() => engine()?.zoom(-1)}
              >
                <MinusIcon />
              </Button>
            </OnMap>
            {view.bearing !== 0 && (
              <Passing engine={engine}>
                <OnMap>
                  <Button
                    size="sm"
                    aria-label={say("Turn north up")}
                    onClick={() => engine()?.faceNorth()}
                  >
                    <NorthIcon />
                  </Button>
                </OnMap>
              </Passing>
            )}
          </div>
        </Passing>
      )}
    </div>
  );
}
