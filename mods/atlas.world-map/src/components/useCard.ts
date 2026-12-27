// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which card is open: a place's, or a group's. It holds numbers, not people: somebody who has gone, or whose
// kind was turned off, leaves the card by that alone.

import { useCallback, useMemo, useRef, useState } from "react";
import type { Spot } from "../lib/people";
import { useWish } from "./keyboard";

export interface Card {
  /** The places it is about, in the order of the list. */
  members: Spot[];
  /** The one it shows in full; null for the list of a group. */
  spot: Spot | null;
  /** The number of the one the list of a group is shown again after. */
  after: number | null;
  /** Another one for each press on the map: the card of another group starts at its top. */
  opening: number;
}

interface Open {
  members: ReadonlySet<number>;
  n: number | null;
  after: number | null;
  opening: number;
}

export function useCard(placed: readonly Spot[]) {
  const [open, setOpen] = useState<Open | null>(null);
  /** The keyboard goes along to a card that was asked for from a list. A press on the map leaves it there. */
  const wish = useWish();
  /** The row in the list beside the map that a card was opened from. */
  const opener = useRef<Element | null>(null);
  /** How often the map was pressed. */
  const presses = useRef(0);

  const card = useMemo<Card | null>(() => {
    if (!open) return null;
    const members = placed.filter(({ n }) => open.members.has(n));
    if (members.length === 0) return null;
    const spot =
      members.length === 1 ? members[0] : (members.find(({ n }) => n === open.n) ?? null);
    return { members, spot, after: open.after, opening: open.opening };
  }, [open, placed]);

  /** A press on the map: on a pin, whose card opens, or beside them all, which closes any. */
  const press = useCallback((members: readonly number[] | null) => {
    opener.current = null;
    presses.current += 1;
    const opening = presses.current;
    setOpen(members && { members: new Set(members), n: null, after: null, opening });
  }, []);
  /** Open the card of one place: from its row in the list, or without one when PM asked for it. */
  const openSpot = useCallback(
    ({ n }: Spot, row: Element | null = null) => {
      opener.current = row;
      wish.make();
      setOpen({ members: new Set([n]), n, after: null, opening: presses.current });
    },
    [wish],
  );
  /** Within a group: one of its places, or back to all of them. */
  const turnTo = useCallback(
    (n: number | null) => {
      wish.make();
      setOpen((now) => now && { ...now, n, after: now.n });
    },
    [wish],
  );
  const close = useCallback(() => {
    // Back to the row, where it still is. Otherwise the map gets the keyboard, as it does from every button
    // that goes (keyboard.tsx).
    if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
    opener.current = null;
    setOpen(null);
  }, []);
  return { card, wish, press, openSpot, turnTo, close };
}
