// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tidying up a large inbox (#1497), as the page says it. Which mails make a pile and where it would go is
// worked out in Rust.

import { emptyRule, type RuleForm } from "./mailRules";
import type { MailMove, MailPile } from "./types";
import { formatNumber, localFormat } from "./format";

/** How old mail has to be to be tidied, in days. */
export const TIDY_AGES = [
  { days: 14, words: "Older than two weeks" },
  { days: 90, words: "Older than three months" },
  { days: 365, words: "Older than a year" },
  { days: 0, words: "All of it" },
] as const;

export const mailsWords = (n: number) => (n === 1 ? "1 mail" : `${formatNumber(n)} mails`);

export const pileName = (pile: Pick<MailPile, "kind" | "name">) =>
  pile.kind === "newsletters"
    ? "Other newsletters"
    : pile.kind === "old"
      ? "More than a year old"
      : pile.name;

const monthOf = localFormat({ month: "short", year: "numeric" });
const month = (iso: string) => monthOf(new Date(iso));

/** `3 senders, 12 unread, Mar 2024 to Nov 2026`. */
export function pileWords(pile: MailPile): string {
  const [from, to] = [month(pile.oldest), month(pile.newest)];
  return [
    pile.senders > 1 && `${formatNumber(pile.senders)} senders`,
    pile.unread > 0 && `${formatNumber(pile.unread)} unread`,
    from === to ? from : `${from} to ${to}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** How far a move is, from 0 to 1. */
export function movePart(move: MailMove): number {
  if (move.mails === 0) return 1;
  // What was moved somewhere else meanwhile is out of the way too.
  return move.state.startsWith("back")
    ? 1 - move.moved / move.mails
    : (move.mails - move.to_go) / move.mails;
}

/** What a move is doing. `folder` is where to, as the page calls it. */
export function moveWords(move: MailMove, folder: string): string {
  const at = `${formatNumber(move.moved)} of ${formatNumber(move.mails)}`;
  switch (move.state) {
    case "moving":
      return `${at} moved to ${folder}`;
    case "stopped":
      return `Stopped. ${at} moved to ${folder}`;
    case "done":
      return `${mailsWords(move.moved)} moved to ${folder}`;
    case "back":
      return `Putting back, ${formatNumber(move.moved)} to go`;
    case "back_stopped":
      return `${mailsWords(move.moved)} still in ${folder}`;
  }
}

/** A rule that does with new mail what was done with a pile. Null for a pile that no rule can tell. */
export function ruleFrom(move: MailMove, folder: { id: number; name: string }): RuleForm | null {
  const at = move.who.indexOf(":");
  const [kind, value] = at < 0 ? [move.who, ""] : [move.who.slice(0, at), move.who.slice(at + 1)];
  const rule: RuleForm = { ...emptyRule(move.source_id), place: "folder", folder };
  if (kind === "at" || kind === "from") return { ...rule, from: value };
  return kind === "news" ? { ...rule, newsletters: true } : null;
}
