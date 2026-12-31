// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The card of a place the person saved in Google Maps.

import { Button } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import { listName, type SavedPlace } from "../lib/saved";
import type { MapEngine } from "../map/engine";
import { Passing, type Wish } from "./keyboard";
import { Card } from "./PlaceCard";

export const savedName = ({ name }: SavedPlace): string => name || say("No name");

export function SavedCard({
  place,
  wish,
  engine,
  onGo,
  onClose,
}: {
  place: SavedPlace;
  wish: Wish;
  engine: () => MapEngine | null;
  /** There while there is a map to go anywhere on. */
  onGo?: () => void;
  onClose: () => void;
}) {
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
      {onGo && (
        <Passing engine={engine}>
          <Button size="sm" className="mt-3" onClick={onGo}>
            {say("Go there")}
          </Button>
        </Passing>
      )}
    </Card>
  );
}
