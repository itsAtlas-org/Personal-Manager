// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The rows of the People list. Each row is a tick box (always drawn, not Google's circle that turns
// into one on hover: a box that only shows when pointed at was a box nobody found), the initials
// circle, the name with one secondary line, the label chips and a star. The view's header row holds
// the box that ticks everyone shown. A long list is kept cheap by `LongRows`, which builds a row only
// once the scrolling comes near it. (Not by `content-visibility: auto` on each row as well: every row
// it wakes or puts to sleep redraws the pane behind it, which in Skylight was most of a scroll.)
//
// One tab stop for the whole list (the row you last touched), arrow keys between rows. The menu is
// ONE handler on the list: it finds the row under the pointer, so a right-click, the Menu key and
// Shift+F10 on any control in a row all land on it. Dialogs are rendered by the view, outside this
// element, because PM's Modal isn't portalled and a right-click inside one would otherwise bubble
// here and open the row menu over the dialog.

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { formatDate } from "../../lib/format";
import { secondaryLine } from "../../lib/people";
import { isLongChip, rowChips } from "../../lib/peopleLabels";
import { minutesFrom } from "../../lib/personTime";
import { photoShelf } from "../../lib/personPhotos";
import { relationWords } from "../../lib/relations";
import type { PersonRow } from "../../lib/types";
import { Button } from "../ui";
import { LongRows } from "../LongRows";
import { ShortLabelName } from "./LabelChipName";
import { PersonCircle } from "./PersonCircle";
import { TimeChip } from "./TimeThere";
import { useZoneClock } from "./useZoneClock";
import { YouBadge } from "./YouBadge";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

/** About how tall a whole row is, until the first ones have been measured. */
const ROW_PX = 57;
const rowKey = (row: PersonRow) => row.id;

/** What a row keeps for the rest of it before its label chips, in rem: the box, the circle, the name (at its
 *  narrowest), the star and the gaps; and for their time ("+5 h 30"), or for Restore in place of the star. */
const BESIDE_CHIPS_REM = 17;
const EXTRA_REM = 4;

interface Props {
  rows: readonly PersonRow[];
  /** What each label's chip says, by the label's id (`chipNames`). */
  chipNames: ReadonlyMap<number, string>;
  /** The labels each label is under, by its id. */
  labelsAbove: ReadonlyMap<number, readonly number[]>;
  /** The people ticked for the bulk actions. */
  checked: ReadonlySet<number>;
  /** The person whose record is open. */
  activeId: number | null;
  /** The list is the Trash: rows say since when, and offer Restore where the star is. */
  inTrash: boolean;
  onOpen: (row: PersonRow, e: MouseEvent) => void;
  /** Tick or untick one row; `shift` extends from the last one touched. */
  onToggle: (row: PersonRow, shift: boolean) => void;
  onStar: (row: PersonRow) => void;
  onRestore: (row: PersonRow) => void;
  onMenu: (e: MouseEvent, row: PersonRow) => void;
}

export function PeopleList({
  rows,
  chipNames,
  labelsAbove,
  checked,
  activeId,
  inTrash,
  onOpen,
  onToggle,
  onStar,
  onRestore,
  onMenu,
}: Props) {
  // The row that holds the list's one tab stop: the one last focused, else the open one, else the first.
  const [stop, setStop] = useState<number | null>(null);
  const tabId =
    [stop, activeId].find((id) => id !== null && rows.some((r) => r.id === id)) ?? rows[0]?.id;
  // One clock for every row. A minute is enough: the chips show a difference, not a time.
  const clock = useZoneClock(60_000);

  const [shelf] = useState(photoShelf);

  // How much of a row its chips may have, in rem, so they follow Text size too. Measured once for the
  // list, never row by row.
  const listRef = useRef<HTMLUListElement>(null);
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      // (No width at all: not laid out, so there is nothing to fit.)
      if (list.clientWidth > 0) setRoom(list.clientWidth / rem - BESIDE_CHIPS_REM);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(list);
    return () => ro.disconnect();
  }, []);

  function onKeyDown(e: KeyboardEvent<HTMLUListElement>) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const li = (e.target as HTMLElement).closest<HTMLElement>("[data-person-id]");
    if (!li) return;
    const at = rows.findIndex((r) => r.id === Number(li.dataset.personId));
    const to = rows[at + (e.key === "ArrowDown" ? 1 : -1)];
    if (!to) return;
    e.preventDefault();
    e.currentTarget.querySelector<HTMLElement>(`[data-person-main="${to.id}"]`)?.focus();
  }

  function onContextMenu(e: MouseEvent<HTMLUListElement>) {
    const li = (e.target as HTMLElement).closest<HTMLElement>("[data-person-id]");
    const row = li && rows.find((r) => r.id === Number(li.dataset.personId));
    if (row) onMenu(e, row);
  }

  return (
    <ul
      ref={listRef}
      aria-label={inTrash ? say("People in Trash") : say("People")}
      className="m-0 list-none p-0"
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
    >
      <LongRows
        items={rows}
        rowKey={rowKey}
        rowPx={ROW_PX}
        // Where Tab lands, and whose record is open.
        keep={[rows.findIndex((r) => r.id === tabId), rows.findIndex((r) => r.id === activeId)]}
        gap={(ref, height) => <li ref={ref} aria-hidden style={{ height }} />}
      >
        {(row, index) => {
          const isChecked = checked.has(row.id);
          const isActive = row.id === activeId;
          const tab = row.id === tabId ? 0 : -1;
          // Your own clock is the one the others are measured against.
          const apart =
            inTrash || row.is_me ? null : minutesFrom(clock.mine, row.zone_hint, clock.now);
          const left = inTrash || apart ? room - EXTRA_REM : room;
          const chips = rowChips(row.labels, labelsAbove, chipNames, left);
          const allLabels = sayCommas(row.labels.map((l) => l.name));
          const second =
            inTrash && row.trashed_at
              ? say("In Trash since {trashedAt}", { trashedAt: formatDate(row.trashed_at) })
              : secondaryLine(row);
          return (
            <li
              data-person-id={row.id}
              aria-setsize={rows.length}
              aria-posinset={index + 1}
              onFocus={() => setStop(row.id)}
              data-active={isActive ? "" : undefined}
              className={`pm-people-row flex items-center gap-3 border-b border-border px-4 py-2 ${
                isActive ? "bg-accent-soft" : isChecked ? "bg-surface" : "hover:bg-surface"
              }`}
            >
              {/* onClick, not onChange: the click carries Shift, which extends from the last row
                touched. */}
              <input
                type="checkbox"
                aria-label={say("Select {displayName}", { displayName: row.display_name })}
                checked={isChecked}
                tabIndex={tab}
                onChange={() => {}}
                onClick={(e) => onToggle(row, e.shiftKey)}
                className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--accent)]"
              />
              <PersonCircle
                id={row.id}
                ident={row.uid}
                name={row.display_name}
                photo={row.photo}
                load={shelf}
                className="pm-people-circle h-9 w-9 text-xs"
              />
              <button
                type="button"
                data-person-main={row.id}
                tabIndex={tab}
                aria-current={isActive ? "true" : undefined}
                onClick={(e) => onOpen(row, e)}
                // Less in a narrow list, where a time beside it would push the star off the row.
                className="min-w-[min(7rem,24%)] flex-1 text-left"
              >
                {/* Your own row wraps: in a narrow list the badge goes under the name, not in its place. */}
                <span
                  className={`flex items-center gap-x-1.5 text-sm text-ink ${row.is_me ? "flex-wrap" : ""}`}
                >
                  <span className="truncate">{row.display_name}</span>
                  {row.is_me && <YouBadge />}
                  {/* What they are to you, quietly; it narrows before the name does. */}
                  {!!row.relations?.length && (
                    <span className="min-w-0 shrink-[4] truncate text-xs text-ink3">
                      {relationWords(row.relations)}
                    </span>
                  )}
                </span>
                {second && <span className="block truncate text-xs text-ink3">{second}</span>}
              </button>
              <TimeChip minutes={apart} />
              {row.labels.length > 0 && (
                // The chips are only as many as fit; the title, and a screen reader, have every label by
                // its whole path. How many fit is a guess, so any of them narrows if it must, a long one
                // first, and the count after them is outside the box that clips.
                <span
                  data-label-chips
                  title={allLabels}
                  className="relative hidden min-w-0 shrink-[99] items-center gap-1 sm:flex"
                >
                  <span className="sr-only">{say("Labels: {allLabels}", { allLabels })}</span>
                  {chips.shown.length > 0 && (
                    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
                      {chips.shown.map((l) => (
                        <span
                          key={l.id}
                          aria-hidden
                          className={`flex max-w-[8rem] rounded-full border border-ink4 px-2 py-0.5 text-xs text-ink3 ${
                            isLongChip(l.name) && chips.shown.length > 1
                              ? "min-w-[5rem] shrink-[99]"
                              : "min-w-0"
                          }`}
                        >
                          <ShortLabelName name={l.name} />
                        </span>
                      ))}
                    </span>
                  )}
                  {chips.more > 0 && (
                    <span
                      aria-hidden
                      className={`text-xs text-ink3 ${chips.shown.length > 0 ? "shrink-0" : "min-w-0 truncate"}`}
                    >
                      {chips.shown.length > 0
                        ? `+${chips.more}`
                        : sayCount(chips.more, "{n} label", "{n} labels")}
                    </span>
                  )}
                </span>
              )}
              {inTrash ? (
                <Button
                  variant="tertiary"
                  size="xs"
                  tabIndex={tab}
                  aria-label={say("Restore {displayName}", { displayName: row.display_name })}
                  onClick={() => onRestore(row)}
                >
                  {say("Restore")}
                </Button>
              ) : (
                <button
                  type="button"
                  tabIndex={tab}
                  aria-pressed={row.starred}
                  aria-label={say("Star {displayName}", { displayName: row.display_name })}
                  onClick={() => onStar(row)}
                  className={`shrink-0 px-1 text-base leading-none ${
                    row.starred ? "text-st-look" : "text-ink3 hover:text-ink2"
                  }`}
                >
                  {row.starred ? "★" : "☆"}
                </button>
              )}
            </li>
          );
        }}
      </LongRows>
    </ul>
  );
}
