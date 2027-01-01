// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM says about the pages it brought out of Notion (#1728): how far it is, what came of it, and what had
// to stay behind, so that nobody closes their Notion believing it all came.

import type { NotionOutcome, NotionProgress, NotionRoot } from "./types";
import { say, sayCommas, sayCount } from "../kit/lib/words";

/** What a page or a database at the top holds, and how much of it isn't in PM yet. */
export function rootWords(root: NotionRoot): string {
  // Notion counts a page's own page too.
  const parts = [
    root.pages > 1
      ? sayCount(root.pages, "{n} page", "{n} pages")
      : root.database
        ? say("Database")
        : sayCount(1, "{n} page", "{n} pages"),
  ];
  if (root.fresh === 0 && root.changed === 0 && root.deleted === 0) parts.push(say("all in PM"));
  else {
    // All of it new is what somebody expects who never brought anything.
    if (root.fresh > 0 && root.fresh < root.pages)
      parts.push(sayCount(root.fresh, "{n} not in PM yet", "{n} not in PM yet"));
    if (root.changed > 0)
      parts.push(sayCount(root.changed, "{n} changed in Notion", "{n} changed in Notion"));
    if (root.deleted > 0)
      parts.push(sayCount(root.deleted, "{n} deleted in PM", "{n} deleted in PM"));
  }
  return sayCommas(parts);
}

/** What a run brought, in one line. */
export function broughtWords(p: NotionProgress): string {
  const parts = [
    p.added > 0 && sayCount(p.added, "{n} new document", "{n} new documents"),
    p.updated > 0 && sayCount(p.updated, "{n} brought up to date", "{n} brought up to date"),
    p.same > 0 && sayCount(p.same, "{n} unchanged", "{n} unchanged"),
  ].filter((part) => part !== false);
  return parts.length > 0 ? sayCommas(parts) : say("Nothing new");
}

/** How the last run ended. */
export function endedWords(ended: NotionOutcome["ended"], when: string): string {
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

/** By the names Rust gives them (`notion::markdown::Missed`). */
const MISSED: Record<string, (n: number) => string> = {
  button: (n) => sayCount(n, "{n} button", "{n} buttons"),
  view: (n) =>
    sayCount(n, "{n} view of a database on another page", "{n} views of databases on other pages"),
  file: (n) => sayCount(n, "{n} file PM couldn’t fetch", "{n} files PM couldn’t fetch"),
  shut: (n) =>
    sayCount(
      n,
      "{n} part Notion doesn’t give to other apps",
      "{n} parts Notion doesn’t give to other apps",
    ),
  unknown: (n) => sayCount(n, "{n} part PM doesn’t know", "{n} parts PM doesn’t know"),
};

/** What had to stay behind, a line for each kind. One this page doesn't know is counted with the unknown. */
export function missedWords(missed: Record<string, number>): string[] {
  const counted: Record<string, number> = {};
  for (const [kind, n] of Object.entries(missed)) {
    const known = Object.keys(MISSED).includes(kind) ? kind : "unknown";
    counted[known] = (counted[known] ?? 0) + n;
  }
  return Object.keys(MISSED)
    .filter((kind) => (counted[kind] ?? 0) > 0)
    .map((kind) => MISSED[kind](counted[kind]));
}

/** Whether there is anything to say of a run beyond its one line. */
export const hasMore = (p: NotionProgress): boolean =>
  p.inside + p.deleted + p.pictures + p.files + p.failed_in_all + p.kept.length > 0 ||
  Object.keys(p.missed).length > 0;
