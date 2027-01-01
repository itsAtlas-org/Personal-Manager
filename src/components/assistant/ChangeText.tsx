// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a change says, wherever it stands: under the Focus box, in the review and in the log (#1445).

import { writeDates } from "../../lib/format";
import { Button, Callout } from "../ui";
import type { AssistantEntry, AssistantField } from "../../lib/types";
import {
  cameToNothing,
  carried,
  eventFacts,
  facts,
  inMod,
  isEvent,
  isWhole,
  verb,
  type Fact,
} from "./changeWords";
import { say, sayCommas } from "../../kit/lib/words";

function Facts({ list }: { list: Fact[] }) {
  if (list.length === 0) return null;
  return (
    <ul className="mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-ink3">
      {list.map((f) => (
        <li key={f.label} className="[overflow-wrap:anywhere]">
          {f.label}: {f.from !== null && <span>{f.from} → </span>}
          <span className="font-medium text-ink2">{f.to}</span>
        </li>
      ))}
    </ul>
  );
}

/** The line and what is different. `why` adds the reason and what it is based on. */
export function ChangeText({ entry, why = false }: { entry: AssistantEntry; why?: boolean }) {
  const undone = entry.state === "undone";
  const status = carried(entry);
  return (
    <div className="min-w-0">
      <p className={`text-sm [overflow-wrap:anywhere] ${undone ? "text-ink3" : "text-ink2"}`}>
        {verb(entry)}{" "}
        <span
          className={`font-medium ${undone && !cameToNothing(entry) ? "line-through" : "text-ink"}`}
        >
          {entry.about}
        </span>
      </p>
      <Facts
        list={
          isEvent(entry)
            ? eventFacts(entry)
            : [...facts(entry.fields, isWhole(entry)), ...inMod(entry)]
        }
      />
      {status && <p className="mt-0.5 text-xs text-ink2 [overflow-wrap:anywhere]">{status}</p>}
      {why && entry.reason && (
        <p className="mt-1 text-xs text-ink3 [overflow-wrap:anywhere]">
          {writeDates(entry.reason)}
          {entry.based_on.length > 0 && (
            <> {say("Based on: {join}.", { join: sayCommas(entry.based_on) })}</>
          )}
        </p>
      )}
    </div>
  );
}

/** The thing isn't as it was: what is different, and the choice to go ahead all the same. */
export function MovedOn({
  since,
  goAhead,
  leave,
  busy,
  onGoAhead,
  onLeave,
}: {
  since: AssistantField[];
  goAhead: string;
  leave?: string;
  busy: boolean;
  onGoAhead: () => void;
  onLeave?: () => void;
}) {
  return (
    <Callout tone="warning" body="ink" live className="mt-2">
      <p className="text-ink2">{say("It has changed since. Nothing was done.")}</p>
      <Facts list={facts(since, false)} />
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={onGoAhead}>
          {goAhead}
        </Button>
        {onLeave && (
          <Button size="sm" variant="tertiary" disabled={busy} onClick={onLeave}>
            {leave}
          </Button>
        )}
      </div>
    </Callout>
  );
}
