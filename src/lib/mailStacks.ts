// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The rows of the Mail tab's list: a mail each, or one for a whole conversation, which opens into its
// mails. What is done to a row is done to every mail it stands for.

import { partyName } from "./mail";
import type { MailRow, MailTag } from "./types";
import { say, sayCommas } from "../kit/lib/words";

/** The most mails one press may name (`AT_ONCE` in `commands/mail_filing.rs`). */
export const MOST_PICKED = 500;

export interface MailLine {
  /** The mail that is drawn and opens: the newest it stands for. */
  mail: MailRow;
  /** Every mail it stands for, the newest first. */
  stack: readonly MailRow[];
  /** How many mails the conversation has whose first row this is; 1 for a mail by itself. */
  of: number;
  /** Those are shown under it. */
  open: boolean;
  /** One of them. */
  under: boolean;
}

/** A row's mails, itself first. */
export const mailsOf = (row: MailRow): MailRow[] => [row, ...(row.rest ?? [])];

/** The rows without the mails that are on their way out. The next mail of a conversation takes its place. */
export function without(rows: readonly MailRow[], gone: ReadonlySet<number>): MailRow[] {
  if (gone.size === 0) return [...rows];
  return rows.flatMap((row) => {
    const mails = mailsOf(row);
    const left = mails.filter((m) => !gone.has(m.id));
    if (left.length === mails.length) return [row];
    return left.length === 0 ? [] : [{ ...left[0], rest: left.slice(1) }];
  });
}

/** The lines to draw. A conversation is open while any of its mails is in `opened`. */
export function mailLines(rows: readonly MailRow[], opened: ReadonlySet<number>): MailLine[] {
  return rows.flatMap((row) => {
    const mails = mailsOf(row);
    const open = mails.length > 1 && mails.some((m) => opened.has(m.id));
    if (!open) return [{ mail: row, stack: mails, of: mails.length, open, under: false }];
    return mails.map((mail, i) => ({
      mail,
      stack: [mail],
      of: i === 0 ? mails.length : 1,
      open: i === 0,
      under: i > 0,
    }));
  });
}

/** Which conversations are open once this one is opened or folded: known by any of its mails, as the first
 *  can leave the list. */
export function unfold(opened: ReadonlySet<number>, row: MailRow, open: boolean): Set<number> {
  const next = new Set(opened);
  for (const { id } of mailsOf(row))
    if (open) next.add(id);
    else next.delete(id);
  return next;
}

const union = <T, K>(all: readonly T[], key: (one: T) => K): T[] => [
  ...new Map(all.map((one) => [key(one), one])).values(),
];

/** What a row says of all its mails: unread if one is, with every file, label and tag. */
export function together(line: MailLine): MailRow {
  const { mail, stack } = line;
  if (stack.length === 1) return mail;
  return {
    ...mail,
    unread: stack.some((m) => m.unread),
    flagged: stack.some((m) => m.flagged),
    files: stack.reduce((n, m) => n + m.files, 0),
    labels: union(
      stack.flatMap((m) => m.labels),
      (l) => l,
    ),
    tags: union(
      stack.flatMap((m) => m.tags),
      (t) => t.id,
    ),
  };
}

/** Who wrote in a conversation, in the order they came in. What the person sent is theirs. */
export const talkers = (stack: readonly MailRow[]): string =>
  sayCommas(
    union(
      [...stack].reverse().map((m) => (m.to.length > 0 ? say("you") : partyName(m.from))),
      (name) => name,
    ),
  );

/** The tags that all of them have. */
export const sharedTags = (mails: readonly MailRow[]): MailTag[] =>
  (mails[0]?.tags ?? []).filter((t) => mails.every((m) => m.tags.some((o) => o.id === t.id)));

/** What is picked once `ids` are pressed: all of them, or none if they all were. No more than one press
 *  may name. */
export function pick(
  picked: ReadonlySet<number>,
  ids: readonly number[],
  on = !ids.every((id) => picked.has(id)),
): Set<number> {
  const next = new Set(picked);
  for (const id of ids)
    if (!on) next.delete(id);
    else if (next.size < MOST_PICKED) next.add(id);
  return next;
}

/** The mails of the lines from one row to another, both among them, whichever stands first. */
export function between(lines: readonly MailLine[], from: number, to: number): number[] {
  const at = [from, to].map((id) => lines.findIndex((l) => l.stack.some((m) => m.id === id)));
  if (at.includes(-1)) return [];
  return lines.slice(Math.min(...at), Math.max(...at) + 1).flatMap((l) => l.stack.map((m) => m.id));
}
