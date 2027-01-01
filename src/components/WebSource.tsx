// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { formatDate } from "../lib/format";
import type { OnlineCitation, WebCitation } from "../lib/types";
import { webSourceLink } from "../lib/webSearch";
import { say } from "../kit/lib/words";

export const SOURCE_LINK =
  "border-0 bg-transparent p-0 text-left align-baseline text-accent-text underline decoration-dotted underline-offset-2 transition hover:brightness-110 motion-reduce:transition-none";

/** A web page an answer cites: its title, and in plain sight whose page it is, since the title is that
 *  page's own claim. The link goes to the system browser, like every other (`useExternalLinks`). An
 *  answer from before PM was last opened has no address: none is stored. */
export function WebSource({ source }: { source: WebCitation }) {
  if (source.url === null) {
    return (
      <>
        {say("A web page (its link isn't kept){x}", {
          x: source.fetched_at ? `, ${formatDate(source.fetched_at)}` : "",
        })}
      </>
    );
  }
  const link = webSourceLink(source.url);
  // Nothing PM would link to (`webSourceLink`): the words alone.
  if (!link) return <>{source.title}</>;
  return (
    <>
      <a href={link.href} target="_blank" rel="noreferrer" className={SOURCE_LINK}>
        {source.title}
      </a>{" "}
      <span>
        {link.host}
        {source.fetched_at ? `, ${formatDate(source.fetched_at)}` : ""}
      </span>
    </>
  );
}

/** A file an answer found at its service and PM doesn't have: its title opens its page there. */
export function OnlineSource({ source }: { source: OnlineCitation }) {
  const link = source.url === null ? null : webSourceLink(source.url);
  return (
    <>
      {link ? (
        <a href={link.href} target="_blank" rel="noreferrer" className={SOURCE_LINK}>
          {source.title}
        </a>
      ) : (
        source.title
      )}{" "}
      <span>{say("in {place}, not in PM", { place: source.place })}</span>
    </>
  );
}
