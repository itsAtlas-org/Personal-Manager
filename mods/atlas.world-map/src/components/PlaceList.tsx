// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A list of places: whose each is, what it is to them, and the address. The words are other people's, so each
// piece keeps its own direction (`bdi`) and can't turn or hide what stands beside it.
//
// As in PM's own list of people, Tab stops at it once and the arrow keys go from row to row.

import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { Button } from "../../../../src/kit";
import { labelOf, lineOf, type Spot } from "../lib/people";
import { PinIcon } from "./icons";
import { whenHere, type Wish } from "./keyboard";
import { say } from "../../../../src/kit/lib/words";

/** How many rows are drawn at first, and how many more each time the person asks. */
export const ROWS_AT_ONCE = 200;

export const nameOf = ({ name }: Spot): string => name.trim() || say("No name");

const rowsOf = (list: HTMLElement): HTMLElement[] => [...list.querySelectorAll("button")];

export function onArrows(event: KeyboardEvent<HTMLUListElement>): void {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step === undefined) return;
  const rows = rowsOf(event.currentTarget);
  const next = rows[rows.indexOf(document.activeElement as HTMLElement) + step];
  event.preventDefault();
  next?.focus();
}

export function PlaceList({
  spots,
  chosen = null,
  aboutChosen,
  after = null,
  wish,
  onPick,
}: {
  spots: readonly Spot[];
  /** The number of the one whose card is open, or that was asked for. */
  chosen?: number | null;
  /** The id of what a screen reader says of that one besides. */
  aboutChosen?: string;
  /** The number of the one that the person comes back from, whose row then takes the keyboard. */
  after?: number | null;
  wish?: Wish;
  onPick: (spot: Spot) => void;
}) {
  const [cameFrom] = useState(() => spots.findIndex(({ n }) => n === after));
  const [most, setMost] = useState(
    () => ROWS_AT_ONCE * Math.max(1, Math.ceil((cameFrom + 1) / ROWS_AT_ONCE)),
  );
  const rows = spots.slice(0, most);
  /** The number of the row the keyboard was on last. Tab stops there, or at the chosen row, or at the first. */
  const [stop, setStop] = useState<number | null>(null);
  const tabRow =
    [stop, chosen].find((n) => n !== null && rows.some((row) => row.n === n)) ?? rows[0]?.n;

  const list = useRef<HTMLUListElement>(null);
  const focusRow = (at: number) => {
    if (list.current) rowsOf(list.current)[at]?.focus();
  };
  useLayoutEffect(() => {
    if (cameFrom === -1 || !wish?.take()) return;
    const row = list.current && rowsOf(list.current)[cameFrom];
    whenHere(() => row?.focus());
    row?.scrollIntoView?.({ block: "center" });
  }, [cameFrom, wish]);

  /** The first of the rows that the person asked for last. */
  const firstNew = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (firstNew.current !== null) focusRow(firstNew.current);
  }, [most]);

  /** The row the keyboard was on last, or the button under them, and how far down that is. */
  const last = useRef<{ row: Element; at: number } | null>(null);
  const onFocus = ({ target, currentTarget }: FocusEvent<HTMLUListElement>) => {
    const at = rowsOf(currentTarget).indexOf(target);
    last.current = { row: target, at };
    setStop(rows[at]?.n ?? null);
  };
  // Somebody who goes while the keyboard is on them leaves it to whoever takes their place in the list.
  useLayoutEffect(() => {
    if (!list.current || !last.current || last.current.row.isConnected) return;
    const isLost = document.hasFocus() && document.activeElement === document.body;
    if (isLost) focusRow(Math.min(last.current.at, rowsOf(list.current).length - 1));
    last.current = null;
  }, [spots]);
  return (
    <>
      <ul ref={list} className="flex flex-col" onKeyDown={onArrows} onFocus={onFocus}>
        {rows.map((spot) => {
          const line = lineOf(spot);
          return (
            <li key={spot.n}>
              <Button
                variant="tertiary"
                size="sm"
                className="wm-row w-full aria-[current=true]:bg-surface"
                tabIndex={spot.n === tabRow ? 0 : -1}
                aria-current={spot.n === chosen || undefined}
                aria-describedby={spot.n === chosen ? aboutChosen : undefined}
                onClick={() => onPick(spot)}
              >
                <span className="flex min-w-0 flex-1 items-start gap-2 text-left">
                  <PinIcon shape={spot.kind} />
                  <span className="min-w-0 flex-1">
                    <bdi className="block truncate text-sm text-ink">{nameOf(spot)}</bdi>
                    <span className="block truncate text-xs text-ink2">
                      <bdi>{labelOf(spot)}</bdi>
                      {line !== "" && " · "}
                      {line !== "" && <bdi>{line}</bdi>}
                    </span>
                  </span>
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      {spots.length > most && (
        <Button
          size="xs"
          className="mt-1"
          // When it goes with the rows it stands for, the last of the others gets the keyboard.
          onFocus={({ currentTarget }) => {
            last.current = { row: currentTarget, at: most };
          }}
          onClick={() => {
            firstNew.current = most;
            setMost(most + ROWS_AT_ONCE);
          }}
        >
          {say("Show more ({x} left)", { x: spots.length - most })}
        </Button>
      )}
    </>
  );
}
