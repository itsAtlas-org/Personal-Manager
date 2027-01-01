// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What came of bringing pages over. It stays until the next time, and it names what didn't come: somebody may
// close their Notion account on the strength of it.

import { formatWhen } from "../../lib/format";
import { broughtWords, endedWords, hasMore, missedWords } from "../../lib/notion";
import { said } from "../../lib/said";
import type { NotionNamed, NotionOutcome } from "../../lib/types";
import { Callout, Collapsible } from "../ui";
import { say, sayCount } from "../../kit/lib/words";

export function NotionOutcomeLines({ last }: { last: NotionOutcome }) {
  const p = last.progress;
  const missed = missedWords(p.missed);
  return (
    <div className="mt-3 space-y-2" role="status">
      <p className="text-sm text-ink2">
        {endedWords(last.ended, formatWhen(last.at))}{" "}
        {p.added > 0 && say("New documents wait under To review.")}
      </p>
      {(last.ended === "done" || p.added + p.updated + p.same > 0) && (
        <p className="text-sm text-ink2">{broughtWords(p)}</p>
      )}
      {last.why !== null && <Callout as="p">{said(last.why)}</Callout>}
      {last.ended !== "done" && (
        <p className="text-xs text-ink3">
          {say("Bring them again and PM goes on where it was. Nothing comes twice.")}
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
      {missed.length > 0 && (
        <Names
          title={say("Some things are still only in Notion")}
          names={p.missed_in}
          all={p.missed_in.length}
          above={missed}
        />
      )}
      {p.kept.length > 0 && (
        <Names
          title={sayCount(
            p.kept.length,
            "{n} page changed in Notion, but you changed it in PM too, so PM left yours",
            "{n} pages changed in Notion, but you changed them in PM too, so PM left yours",
          )}
          names={p.kept}
          all={p.kept.length}
        />
      )}
      {hasMore(p) && (
        <ul className="space-y-0.5 text-xs text-ink3">
          {p.inside > 0 && (
            <li>
              {sayCount(
                p.inside,
                "{n} row without a text of its own is in its database’s table.",
                "{n} rows without a text of their own are in their database’s table.",
              )}
            </li>
          )}
          {p.pictures > 0 && (
            <li>
              {sayCount(
                p.pictures,
                "{n} picture is in its document.",
                "{n} pictures are in their documents.",
              )}
            </li>
          )}
          {p.files > 0 && (
            <li>
              {sayCount(p.files, "{n} file is in the folder.", "{n} files are in the folder.")}
            </li>
          )}
          {p.deleted > 0 && (
            <li>
              {sayCount(
                p.deleted,
                "{n} page you deleted in PM stayed deleted.",
                "{n} pages you deleted in PM stayed deleted.",
              )}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** A line that opens to the pages it is about. */
function Names({
  title,
  names,
  all,
  above = [],
}: {
  title: string;
  names: NotionNamed[];
  all: number;
  above?: string[];
}) {
  return (
    <Collapsible defaultOpen={false} title={<span className="text-xs text-st-due">{title}</span>}>
      <div className="mt-1 max-h-60 space-y-1 overflow-y-auto pl-5 text-xs text-ink3">
        {above.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-4">
            {above.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {above.length > 0 && names.length > 0 && <p>{say("In these pages:")}</p>}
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
