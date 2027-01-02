// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the windows share that bring in another app's export: a part with a heading, and a list of what the
// export holds, to tick or to give to somebody.

import { useId, useMemo, useState, type ReactNode } from "react";

import { foldName } from "../../lib/people";
import { formatNumber } from "../../lib/format";
import { secondaryLine } from "../../lib/people";
import { keepUnmarked, useTickRun } from "../../kit/lib/useTickRun";
import { say } from "../../kit/lib/words";
import { PersonPicker } from "../people/PersonPicker";
import { Button, Input } from "../ui";

/** From how many on a list can be searched. */
const SEARCH_FROM = 10;
/** How many are drawn at first, and with each press for more. */
const PAGE = 50;
const NOBODY: ReadonlySet<number> = new Set();
/** A long list scrolls by itself, so that the chats under the friends and the buttons stay in sight. */
const TALLEST = "max-h-60 overflow-y-auto pr-2";

/** Each row with its place, which is how the page names it to Rust. */
// eslint-disable-next-line react-refresh/only-export-components
export const numbered = <T,>(rows: readonly T[]): [number, T][] => rows.map((row, n) => [n, row]);

export function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="text-sm font-semibold text-ink">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The rows with the searched words, a page of them at a time. */
function useFound<T>(rows: readonly [number, T][], words: (row: T) => string) {
  const [search, setSearch] = useState("");
  const [most, setMost] = useState(PAGE);
  const found = useMemo(() => {
    const wanted = foldName(search);
    return rows.filter(([, row]) => foldName(words(row)).includes(wanted));
  }, [rows, search, words]);
  const drawn = found.slice(0, most);
  return {
    found,
    drawn,
    box: (
      <>
        {rows.length >= SEARCH_FROM && (
          <Input
            type="search"
            aria-label={say("Search by name")}
            placeholder={say("Search by name")}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setMost(PAGE);
            }}
            className="mt-1 w-full px-3 py-1.5 text-sm"
          />
        )}
        {drawn.length === 0 && (
          <p role="status" className="mt-2 text-ink3">
            {say("None of them has those words.")}
          </p>
        )}
      </>
    ),
    more: found.length > most && (
      <Button variant="tertiary" size="sm" onClick={() => setMost(most + PAGE)}>
        {say("Show more")}
      </Button>
    ),
  };
}

/** Ticks for the rows, with a search over long lists. Shift and a click ticks everything between two. */
export function Ticks<T>({
  title,
  rows,
  ticked,
  onTick,
  words,
  line,
}: {
  title: string;
  rows: readonly [number, T][];
  ticked: ReadonlySet<number>;
  onTick: (ticked: ReadonlySet<number>) => void;
  /** What a search looks in. */
  words: (row: T) => string;
  line: (row: T) => { title: string; about: string; off?: boolean };
}) {
  const { found, drawn, box, more } = useFound(rows, words);
  const put = (keys: readonly number[], on: boolean) => {
    const now = new Set(ticked);
    for (const n of keys) {
      if (on) now.add(n);
      else now.delete(n);
    }
    onTick(now);
  };
  const free = (some: readonly [number, T][]) =>
    some.filter(([, row]) => line(row).off !== true).map(([n]) => n);
  const { tick } = useTickRun(free(drawn), put);
  const all = free(found);
  const on = all.length > 0 && all.every((n) => ticked.has(n));
  if (rows.length === 0) return null;
  return (
    <div role="group" aria-label={title}>
      <div className="flex items-baseline justify-between gap-3">
        <h4 className="text-xs font-medium text-ink2">
          {title} ({formatNumber(rows.length)})
        </h4>
        {all.length > 1 && (
          <Button variant="tertiary" size="sm" onClick={() => put(all, !on)}>
            {on ? say("Untick all") : say("Tick all")}
          </Button>
        )}
      </div>
      {box}
      <ul className={`mt-1 divide-y divide-border ${drawn.length > 6 ? TALLEST : ""}`}>
        {drawn.map(([n, row]) => {
          const { title: name, about, off } = line(row);
          return (
            <li key={n}>
              <label
                onMouseDown={keepUnmarked}
                className={`flex items-start gap-3 py-1.5 ${off ? "" : "cursor-pointer"}`}
              >
                <input
                  type="checkbox"
                  className="mt-1 accent-[var(--accent)]"
                  checked={ticked.has(n)}
                  disabled={off}
                  onChange={(e) => tick(e, n, e.target.checked)}
                />
                <span className="min-w-0">
                  <span className="block break-words text-ink">{name}</span>
                  <span className="block break-words text-xs text-ink3">{about}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {more}
    </div>
  );
}

/** Who a row goes to: a contact, or a new one. */
export type Given = { id: number; name: string } | "new";

/** Rows PM can't match by itself: the person says who each is, one by one. */
export function Assign<T>({
  title,
  rows,
  given,
  onGive,
  words,
  line,
  offersNew,
}: {
  title: string;
  rows: readonly [number, T][];
  given: ReadonlyMap<number, Given>;
  onGive: (n: number, to: Given | null) => void;
  words: (row: T) => string;
  line: (row: T) => { title: string; about: string };
  /** Whether a row can become a new contact too. */
  offersNew: boolean;
}) {
  const { drawn, box, more } = useFound(rows, words);
  const [asking, setAsking] = useState<number | null>(null);
  if (rows.length === 0) return null;
  return (
    <div role="group" aria-label={title}>
      <h4 className="text-xs font-medium text-ink2">
        {title} ({formatNumber(rows.length)})
      </h4>
      {box}
      <ul className={`mt-1 divide-y divide-border ${drawn.length > 6 ? TALLEST : ""}`}>
        {drawn.map(([n, row]) => {
          const { title: name, about } = line(row);
          const to = given.get(n);
          const give = (who: Given | null) => {
            setAsking(null);
            onGive(n, who);
          };
          return (
            <li key={n} className="py-1.5">
              <div className="flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block break-words text-ink">{name}</span>
                  <span className="block break-words text-xs text-ink3">{about}</span>
                  {to !== undefined && (
                    <span className="block break-words text-xs text-ink2">
                      {to === "new"
                        ? say("Makes a new contact")
                        : say("Goes to {name}", { name: to.name })}
                    </span>
                  )}
                </span>
                {to !== undefined ? (
                  <Button
                    variant="tertiary"
                    size="sm"
                    aria-label={say("Undo for {name}", { name })}
                    onClick={() => give(null)}
                  >
                    {say("Undo")}
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-expanded={asking === n}
                    aria-label={say("Say who {name} is", { name })}
                    onClick={() => setAsking(asking === n ? null : n)}
                  >
                    {say("Who is this?")}
                  </Button>
                )}
              </div>
              {asking === n && (
                <div className="mt-2 space-y-2">
                  <PersonPicker
                    exclude={NOBODY}
                    leaveOutYou
                    label={say("Search your contacts for {name}", { name })}
                    start={offersNew ? name : ""}
                    onPick={(p) => {
                      // Two contacts of one name are told apart by what the list showed under it.
                      const name = [p.display_name, secondaryLine(p)].filter(Boolean).join(", ");
                      give({ id: p.id, name });
                    }}
                  />
                  {offersNew && (
                    <Button variant="tertiary" size="sm" onClick={() => give("new")}>
                      {say("None of them: make a new contact")}
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {more}
    </div>
  );
}
