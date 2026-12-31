// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The list beside the map: the same places as the pins, for whoever would rather read than look, or uses a
// keyboard or a screen reader. Above it what is shown, below it who couldn't be placed and what would help.

import { useId, useRef, useState } from "react";
import { Button, Collapsible, VisuallyHidden } from "../../../../src/kit";
import {
  KINDS,
  KIND_WORDS,
  countryName,
  countPlaces,
  unplaced,
  whoseWords,
  type Kind,
  type Spot,
} from "../lib/people";
import type { MapEngine } from "../map/engine";
import { PinIcon } from "./icons";
import { Passing, useWished, type Wish } from "./keyboard";
import { PlaceList } from "./PlaceList";
import { Switch } from "./Switch";
import { say, sayCount } from "../../../../src/kit/lib/words";

/** A place that was asked for and has no pin, for the list to open on. */
export interface Unplaced {
  /** Another one for each press of "Show on map". */
  press: number;
  spot: Spot;
  /** For the keyboard to go to its row. */
  wish: Wish;
}

/** The places in one country that PM couldn't put on the map, or the ones that no list would help. */
function Group({
  country,
  spots,
  asked,
  onOpenCountry,
  onOpenPerson,
}: {
  country: string | null;
  spots: readonly Spot[];
  /** The one of them that was asked for. */
  asked: Unplaced | null;
  onOpenCountry: (country: string) => void;
  onOpenPerson: (spot: Spot) => void;
}) {
  const id = useId();
  /** The last press that asked for one of them. */
  const [press, setPress] = useState(asked?.press);
  if (asked && asked.press !== press) setPress(asked.press);
  // The one that was asked for comes first, right under the button that would help.
  const listed = asked ? [asked.spot, ...spots.filter(({ n }) => n !== asked.spot.n)] : spots;
  return (
    <div className="mt-2 text-sm text-ink2">
      <p id={id}>
        {country === null
          ? say("PM couldn't place {places}.", { places: countPlaces(spots) })
          : sayCount(
              spots.length,
              "{country}: {places} needs its postcode list.",
              "{country}: {places} need its postcode list.",
              { country: countryName(country), places: countPlaces(spots) },
            )}
      </p>
      {country !== null && (
        <Button
          size="xs"
          className="mt-1"
          aria-label={say("Get the list for {country}", { country: countryName(country) })}
          onClick={() => onOpenCountry(country)}
        >
          {say("Get the list")}
        </Button>
      )}
      <Collapsible
        // Each press opens it anew, on that one. It stays open once that is over: the keyboard may be in it.
        key={press}
        title={
          <>
            {say("Who they are")}
            {country !== null && <VisuallyHidden>, {countryName(country)}</VisuallyHidden>}
          </>
        }
        defaultOpen={asked !== null}
        className="mt-1"
      >
        {/* The fold cuts off what reaches past it, and the ring round a row does. */}
        <div className="p-1">
          <p className="mb-1 text-xs">{say("Pick one to open it in People.")}</p>
          <PlaceList
            spots={listed}
            chosen={asked?.spot.n}
            aboutChosen={id}
            after={asked?.spot.n}
            wish={asked?.wish}
            onPick={onOpenPerson}
          />
        </div>
      </Collapsible>
    </div>
  );
}

function NotPlaced({
  spots,
  asked,
  engine,
  onOpenCountry,
  onOpenPerson,
}: {
  spots: readonly Spot[];
  asked: Unplaced | null;
  engine: () => MapEngine | null;
  onOpenCountry: (country: string) => void;
  onOpenPerson: (spot: Spot) => void;
}) {
  const groups = unplaced(spots);
  if (groups.length === 0) return null;
  return (
    <div className="border-t border-border2 pt-3">
      <h3 className="pm-h3 text-sm text-ink">{say("Not on the map")}</h3>
      {groups.some(({ country }) => country !== null) && (
        <Collapsible title={say("What is a postcode list?")} defaultOpen={false} className="mt-1">
          <p className="p-1 text-xs text-ink2">
            {say(
              "A postcode list is a small list, not the map. With it PM works out on this computer where an address is. It's downloaded once, and pins need it also while the map is streamed.",
            )}
          </p>
        </Collapsible>
      )}
      {groups.map(({ country, spots: missing }) => (
        <Passing key={country ?? ""} engine={engine}>
          <Group
            country={country}
            spots={missing}
            asked={asked && missing.some(({ n }) => n === asked.spot.n) ? asked : null}
            onOpenCountry={onOpenCountry}
            onOpenPerson={onOpenPerson}
          />
        </Passing>
      ))}
    </div>
  );
}

export function PeoplePanel({
  spots,
  placed,
  asked,
  whyNobody,
  isShown,
  wish,
  engine,
  chosen,
  onPick,
  onShowKind,
  onOpenCountry,
  onOpenPerson,
  onHide,
}: {
  /** Everyone's places of the kinds that are shown; null until PM has said. */
  spots: readonly Spot[] | null;
  /** Those of them that have a pin. */
  placed: readonly Spot[];
  asked: Unplaced | null;
  /** In words, when there is nobody to list. */
  whyNobody: string | null;
  isShown: (kind: Kind) => boolean;
  /** For the keyboard to go to it. */
  wish: Wish;
  engine: () => MapEngine | null;
  chosen: number | null;
  onPick: (spot: Spot) => void;
  onShowKind: (kind: Kind, isShown: boolean) => void;
  onOpenCountry: (country: string) => void;
  onOpenPerson: (spot: Spot) => void;
  onHide: () => void;
}) {
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  useWished(wish, panel);
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-labelledby={id}
      data-help="world-map-people"
      // `relative`: the words for screen readers alone are placed by it, and scroll with the rest of it.
      className="pm-scrollbars relative flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id={id} className="pm-h2 font-head text-lg text-ink">
          {say("People")}
        </h2>
        <Button size="xs" onClick={onHide}>
          {say("Hide list")}
        </Button>
      </div>
      <div
        role="group"
        aria-label={say("Show")}
        className="grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] gap-x-2 gap-y-1"
      >
        {KINDS.map((kind) => (
          <Switch
            key={kind}
            label={KIND_WORDS[kind]}
            icon={<PinIcon shape={kind === "now" ? "now" : "address"} />}
            checked={isShown(kind)}
            onChange={(on) => onShowKind(kind, on)}
          />
        ))}
      </div>
      {whyNobody !== null && <p className="text-sm text-ink2">{whyNobody}</p>}
      {placed.length > 0 && (
        <Passing engine={engine}>
          <div>
            <p className="mb-1 text-xs text-ink2">
              {say("{placed} on the map", { placed: whoseWords(placed) })}
            </p>
            <PlaceList spots={placed} chosen={chosen} onPick={onPick} />
          </div>
        </Passing>
      )}
      {spots !== null && (
        <NotPlaced
          spots={spots}
          asked={asked}
          engine={engine}
          onOpenCountry={onOpenCountry}
          onOpenPerson={onOpenPerson}
        />
      )}
    </section>
  );
}
