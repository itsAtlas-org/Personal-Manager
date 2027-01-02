// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The cards of a place the person saved in Google Maps, and of one of their own places in PM.

import { useState } from "react";
import { Button } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import { offerSaved } from "../lib/offer";
import type { OwnPlace } from "../lib/pm";
import { listName, type SavedPlace } from "../lib/saved";
import type { MapEngine } from "../map/engine";
import { Passing, type Wish } from "./keyboard";
import { Card } from "./PlaceCard";

export const savedName = ({ name }: SavedPlace): string => name || say("No name");

interface Around {
  wish: Wish;
  engine: () => MapEngine | null;
  /** There while there is a map to go anywhere on. */
  onGo?: () => void;
  onClose: () => void;
}

const KIND: Record<OwnPlace["kind"], string> = {
  home: say("Your home"),
  work: say("Where you work"),
  other: say("One of your places"),
};
const ABOUT: Record<OwnPlace["exact"], string | null> = {
  spot: null,
  postcode: say("PM knows the postcode, not the exact spot."),
  town: say("PM knows the town, not the exact spot."),
};

export function OwnCard({ place, wish, engine, onGo, onClose }: Around & { place: OwnPlace }) {
  return (
    <Card title={<bdi>{place.name}</bdi>} wish={wish} onClose={onClose}>
      <p className="mt-1 break-words text-sm text-ink2">{KIND[place.kind]}</p>
      {ABOUT[place.exact] && <p className="mt-1 text-xs text-ink2">{ABOUT[place.exact]}</p>}
      <GoThere engine={engine} onGo={onGo} />
    </Card>
  );
}

function GoThere({ engine, onGo }: Pick<Around, "engine" | "onGo">) {
  return (
    onGo && (
      <Passing engine={engine}>
        <Button size="sm" className="mt-3" onClick={onGo}>
          {say("Go there")}
        </Button>
      </Passing>
    )
  );
}

export function SavedCard({ place, wish, engine, onGo, onClose }: Around & { place: SavedPlace }) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Card title={<bdi>{savedName(place)}</bdi>} wish={wish} onClose={onClose}>
      <p className="mt-1 break-words text-sm text-ink2">
        <bdi>{listName(place.list)}</bdi>
      </p>
      {!place.isExact && (
        <p className="mt-1 text-xs text-ink2">
          {say("About here: Google's file says only roughly where it is.")}
        </p>
      )}
      {problem !== null && (
        <p role="status" className="mt-1 text-xs text-ink2">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-x-2">
        <GoThere engine={engine} onGo={onGo} />
        <Passing engine={engine}>
          <Button
            size="sm"
            className="mt-3"
            onClick={() => void offerSaved([place]).then(setProblem)}
          >
            {say("Tell PM it's yours")}
          </Button>
        </Passing>
      </div>
    </Card>
  );
}
