// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What came of bringing Notion's pages over. It stays until the next time, and it names what didn't come:
// somebody may close their Notion account on the strength of it.

import { formatWhen } from "../../lib/format";
import { said } from "../../lib/said";
import type { NotionNamed, NotionOutcome } from "../../lib/types";
import { Callout, Collapsible } from "../ui";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

function endedWords(ended: NotionOutcome["ended"], when: string): string {
  switch (ended) {
    case "done":
      return say("Last brought over: {when}.", { when });
    case "stopped":
      return say("You stopped it: {when}.", { when });
    case "failed":
      return say("It ended early: {when}.", { when });
    case "closed":
      return say("It ended early because PM was closed. It began: {when}.", { when });
  }
}

export function NotionOutcomeLines({ last }: { last: NotionOutcome }) {
  const p = last.progress;
  const brought = [
    p.added > 0 && sayCount(p.added, "{n} new document", "{n} new documents"),
    p.same > 0 && sayCount(p.same, "{n} in PM already", "{n} in PM already"),
    p.pictures > 0 && sayCount(p.pictures, "{n} picture", "{n} pictures"),
    p.files > 0 && sayCount(p.files, "{n} file in the folder", "{n} files in the folder"),
  ].filter((part) => part !== false);
  return (
    <div className="space-y-2" role="status">
      <p>
        {endedWords(last.ended, formatWhen(last.at))}{" "}
        {p.added > 0 && say("New documents wait under To review.")}
      </p>
      {(last.ended === "done" || brought.length > 0) && (
        <p>{brought.length > 0 ? sayCommas(brought) : say("Nothing new")}</p>
      )}
      {last.why !== null && <Callout as="p">{said(last.why)}</Callout>}
      {last.ended !== "done" && (
        <p className="text-xs text-ink3">
          {say("Choose the export again and PM goes on where it was. Nothing comes twice.")}
        </p>
      )}
      {p.failed_in_all > 0 && (
        <Names
          title={sayCount(
            p.failed_in_all,
            "{n} page couldn’t be brought",
            "{n} pages couldn’t be brought",
          )}
          names={p.failed}
          all={p.failed_in_all}
        />
      )}
      {p.missed > 0 && (
        <Names
          title={sayCount(
            p.missed,
            "{n} file isn’t in the export and is still only in Notion",
            "{n} files aren’t in the export and are still only in Notion",
          )}
          names={p.missed_in}
          all={p.missed_in.length}
        />
      )}
      {p.inside > 0 && (
        <p className="text-xs text-ink3">
          {sayCount(
            p.inside,
            "{n} row without a text of its own is in its database’s table.",
            "{n} rows without a text of their own are in their database’s table.",
          )}
        </p>
      )}
    </div>
  );
}

/** A line that opens to the pages it is about. */
function Names({ title, names, all }: { title: string; names: NotionNamed[]; all: number }) {
  return (
    <Collapsible defaultOpen={false} title={<span className="text-xs text-st-due">{title}</span>}>
      <div className="mt-1 max-h-60 space-y-1 overflow-y-auto pl-5 text-xs text-ink3">
        <ul className="list-disc space-y-0.5 pl-4">
          {names.map((n, i) => (
            <li key={`${i}-${n.title}`}>
              <span className="text-ink2">{n.title}</span>
              {n.why !== null && <> {said(n.why)}</>}
            </li>
          ))}
        </ul>
        {all > names.length && (
          <p>{sayCount(all - names.length, "And {n} more.", "And {n} more.")}</p>
        )}
      </div>
    </Collapsible>
  );
}
