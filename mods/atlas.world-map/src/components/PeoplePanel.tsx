// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The list beside the map: the same places as the pins, for whoever would rather read than look, or uses a
// keyboard or a screen reader. Above it what is shown, below it who couldn't be placed and what would help.

import { useId, useRef } from "react";
import { Button, Collapsible, VisuallyHidden } from "../../../../src/kit";
import { KINDS, KIND_WORDS, countryName, unplaced, type Kind, type Spot } from "../lib/people";
import type { MapEngine } from "../map/engine";
import { PinIcon } from "./icons";
import { Passing, useWished, type Wish } from "./keyboard";
import { PlaceList } from "./PlaceList";
import { Switch } from "./Switch";

const count = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;

function NotPlaced({
  spots,
  engine,
  onOpenCountry,
  onOpenPerson,
}: {
  spots: readonly Spot[];
  engine: () => MapEngine | null;
  onOpenCountry: (country: string) => void;
  onOpenPerson: (spot: Spot) => void;
}) {
  const groups = unplaced(spots);
  if (groups.length === 0) return null;
  return (
    <div className="border-t border-border2 pt-3">
      <h3 className="text-sm text-ink">Not on the map</h3>
      {groups.map(({ country, spots: missing }) => (
        <Passing key={country ?? ""} engine={engine}>
          <div className="mt-2 text-sm text-ink2">
            <p>
              {country === null
                ? `PM couldn't place ${count(missing.length, "address", "addresses")}.`
                : `${countryName(country)}: ${count(missing.length, "address needs", "addresses need")} its postcode list.`}
            </p>
            {country !== null && (
              <Button
                size="xs"
                className="mt-1"
                aria-label={`Get the list for ${countryName(country)}`}
                onClick={() => onOpenCountry(country)}
              >
                Get the list
              </Button>
            )}
            <Collapsible
              title={
                <>
                  Who they are
                  {country !== null && <VisuallyHidden>, {countryName(country)}</VisuallyHidden>}
                </>
              }
              defaultOpen={false}
              className="mt-1"
            >
              {/* The fold cuts off what reaches past it, and the ring round a row does. */}
              <div className="p-1">
                <p className="mb-1 text-xs">Pick one to open it in People.</p>
                <PlaceList spots={missing} onPick={onOpenPerson} />
              </div>
            </Collapsible>
          </div>
        </Passing>
      ))}
    </div>
  );
}

export function PeoplePanel({
  spots,
  placed,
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
        <h2 id={id} className="font-head text-lg text-ink">
          People
        </h2>
        <Button size="xs" onClick={onHide}>
          Hide list
        </Button>
      </div>
      <div
        role="group"
        aria-label="Show"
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
              {count(placed.length, "place", "places")} on the map
            </p>
            <PlaceList spots={placed} chosen={chosen} onPick={onPick} />
          </div>
        </Passing>
      )}
      {spots !== null && (
        <NotPlaced
          spots={spots}
          engine={engine}
          onOpenCountry={onOpenCountry}
          onOpenPerson={onOpenPerson}
        />
      )}
    </section>
  );
}
