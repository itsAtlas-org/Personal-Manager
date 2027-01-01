// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the windows share that bring in another app's export: a part with a heading, and a list of what the
// export holds, to tick.

import { useId, useMemo, useState, type ReactNode } from "react";

import { foldName } from "../../lib/people";
import { formatNumber } from "../../lib/format";
import { keepUnmarked, useTickRun } from "../../kit/lib/useTickRun";
import { say } from "../../kit/lib/words";
import { Button, Input } from "../ui";

/** From how many on a list can be searched. */
const SEARCH_FROM = 10;
/** How many are drawn at first, and with each press for more. */
const PAGE = 50;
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
  const [search, setSearch] = useState("");
  const [most, setMost] = useState(PAGE);
  const found = useMemo(() => {
    const wanted = foldName(search);
    return rows.filter(([, row]) => foldName(words(row)).includes(wanted));
  }, [rows, search, words]);
  const drawn = found.slice(0, most);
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
      {found.length > most && (
        <Button variant="tertiary" size="sm" onClick={() => setMost(most + PAGE)}>
          {say("Show more")}
        </Button>
      )}
    </div>
  );
}
