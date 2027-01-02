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

/** `beside`: the old one and the new one in a box each, for the prompt. */
function Facts({ list, beside = false }: { list: Fact[]; beside?: boolean }) {
  if (list.length === 0) return null;
  if (beside) {
    return (
      <ul className="pm-change-facts">
        {list.map((f) => (
          <li key={f.label}>
            <span className="pm-change-label">{f.label}: </span>
            {f.from !== null && (
              <>
                <span className="pm-change-old">{f.from}</span>
                <span>{" → "}</span>
              </>
            )}
            <span className={f.from === null ? "font-medium" : "pm-change-new"}>{f.to}</span>
          </li>
        ))}
      </ul>
    );
  }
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

/** Why, in quotes and with whose words they are where PM's code didn't write them. */
function Reason({ entry }: { entry: AssistantEntry }) {
  const reason = writeDates(entry.reason);
  const app = entry.origin.from === "app";
  return (
    <p className="mt-1.5 text-xs text-ink3 [overflow-wrap:anywhere]">
      {app
        ? say("The app's reason: “{reason}”", { reason })
        : entry.by_model
          ? say("The AI's reason: “{reason}”", { reason })
          : reason}
      {entry.based_on.length > 0 && (
        <> {say("Based on: {join}.", { join: sayCommas(entry.based_on) })}</>
      )}
    </p>
  );
}

/** The line and what is different. `asks`: as the prompt has it, the two sides beside each other, and with the
 *  reason. */
export function ChangeText({ entry, asks = false }: { entry: AssistantEntry; asks?: boolean }) {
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
        beside={asks}
      />
      {status && <p className="mt-0.5 text-xs text-ink2 [overflow-wrap:anywhere]">{status}</p>}
      {asks && entry.reason && <Reason entry={entry} />}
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
        <Button
          size="sm"
          disabled={busy}
          // Said in a talk, where there is a no beside it.
          data-say={onLeave && "yes"}
          data-ask={`${goAhead}?`}
          onClick={onGoAhead}
        >
          {goAhead}
        </Button>
        {onLeave && (
          <Button size="sm" variant="tertiary" disabled={busy} data-say="no" onClick={onLeave}>
            {leave}
          </Button>
        )}
      </div>
    </Callout>
  );
}
