// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page's few pictures. Each stands beside words that say the same, so none of them is read out.

import { colourOf, washOf, type Area } from "../health/palette";
import type { Place } from "../health/usual";

const PICTURES = {
  night: "M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 7.5V12l3 2",
  steps:
    "M8 3.5c1.9 0 2.9 1.9 2.9 4.2 0 2-.9 3.8-.9 3.8H6.3s-1.2-1.7-1.2-3.8C5.1 5.4 6.1 3.5 8 3.5ZM6.5 14h3.2v1a1.6 1.6 0 0 1-3.2 0ZM16 7c-1.9 0-2.9 1.9-2.9 4.2 0 2 .9 3.8.9 3.8h3.7s1.2-1.7 1.2-3.8C18.9 8.9 17.9 7 16 7ZM14.3 17.5h3.2v1a1.6 1.6 0 0 1-3.2 0Z",
  heart: "M12 20S3.8 15.2 3.8 9.3A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 8.2 2C20.2 15.2 12 20 12 20Z",
  weights: "M3.5 9.5v5M6.5 7v10M17.5 7v10M20.5 9.5v5M6.5 12h11",
  away: "M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0C18.5 14.8 12 21 12 21ZM12 7.7a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6Z",
  mood: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM9 9.5v.5M15 9.5v.5M8.5 14.25c2 1.75 5 1.75 7 0",
  change: "M3.5 16.5l5.5-5.5 4 4 7.5-8M15.5 7h5v5",
} as const;
export type Picture = keyof typeof PICTURES;

export function Badge({ of, area, small }: { of: Picture; area: Area; small?: boolean }) {
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full ${small ? "size-7" : "size-8"}`}
      style={{ background: washOf(area), color: colourOf(area) }}
    >
      <svg
        viewBox="0 0 24 24"
        className={small ? "size-4" : "size-[1.125rem]"}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={PICTURES[of]} />
      </svg>
    </span>
  );
}

const MARKS: Record<Place, string> = {
  above: "M6 2.5 10 9H2Z",
  below: "M6 9.5 2 3h8Z",
  inside: "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
};

/** Where a figure lies beside the usual, as a shape. Above is no better a colour than below. */
export function Mark({ place }: { place: Place }) {
  return (
    <svg aria-hidden viewBox="0 0 12 12" className="size-2.5 shrink-0" fill="currentColor">
      <path d={MARKS[place]} />
    </svg>
  );
}
