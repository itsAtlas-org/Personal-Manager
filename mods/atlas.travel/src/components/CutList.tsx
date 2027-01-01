// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The places of a trip, one under the other, to split it between two of them or to join it with another.

import { Button } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { countryName } from "../places/world";
import type { Reason } from "../trips/cut";
import type { StayDraft } from "../trips/types";
import { daysText, placeText } from "./words";

const whyText = (why: Reason, { country }: StayDraft): string =>
  why === "country"
    ? say("You flew to {country} here", { country: countryName(country) })
    : say("A long stay begins here");

/** "This may be 3 trips". */
export const mayBeText = (reasons: readonly (Reason | null)[]): string | null => {
  const n = reasons.filter((why) => why !== null).length;
  return n === 0
    ? null
    : sayCount(n + 1, "This may be {n} trip", "This may be {n} trips", { n: n + 1 });
};

export interface JoinWith {
  name: string;
  about: string;
  onJoin: () => void;
}

export function CutList({
  stays,
  reasons,
  joins,
  canSplit = true,
  onSplit,
}: {
  stays: readonly StayDraft[];
  /** Why a trip may begin at each of them. */
  reasons: readonly (Reason | null)[];
  joins: readonly JoinWith[];
  canSplit?: boolean;
  /** Begin a trip at each of these. */
  onSplit: (places: readonly number[]) => void;
}) {
  const likely = reasons.flatMap((why, n) => (why === null ? [] : [n]));
  return (
    <div className="space-y-2 border-l-2 border-rule pl-3 text-xs text-ink3">
      <ol aria-label={say("Its places")} className="space-y-1.5">
        {stays.map((stay, n) => {
          const why = reasons[n] ?? null;
          return (
            <li key={n} className="space-y-1.5">
              {n > 0 && canSplit && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant={why === null ? "tertiary" : "secondary"}
                    aria-label={say("Split before {place}", { place: stay.town })}
                    onClick={() => onSplit([n])}
                  >
                    {say("Split here")}
                  </Button>
                  {why !== null && <span>{whyText(why, stay)}</span>}
                </div>
              )}
              <p className="break-words">
                <span className="text-sm text-ink2">{placeText(stay)}</span>
                {stay.from !== "" && <span className="font-num"> · {daysText(stay)}</span>}
              </p>
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap gap-2">
        {likely.length > 1 && (
          <Button size="sm" onClick={() => onSplit(likely)}>
            {say("Split into {n} trips", { n: likely.length + 1 })}
          </Button>
        )}
        {joins.map(({ name, about, onJoin }) => (
          <Button key={`${name} ${about}`} size="sm" variant="tertiary" onClick={onJoin}>
            {say("Join with {name} ({days})", { name, days: about })}
          </Button>
        ))}
      </div>
    </div>
  );
}
