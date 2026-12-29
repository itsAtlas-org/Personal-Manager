// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Mail tab says and how it cuts up what it shows, as pure functions. A mail's words are its
// sender's: they are only ever split into plain strings here, never turned into markup.

import { formatClockIso, formatDate, formatWhen } from "./format";
import type { MailAccount, MailParty, MailRow } from "./types";

/** Who a mail is from, for a list: their name, else their address. */
export const partyName = (p: MailParty) => p.name || p.address || "Unknown sender";

/** Everybody a mail went to, by name and address. */
export const partyWords = (p: MailParty) =>
  p.name && p.address ? `${p.name} <${p.address}>` : p.name || p.address;

export const subjectWords = (subject: string) => subject || "(no subject)";

const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** The heading a mail stands under: Today, Yesterday, or its date. */
export function dayHeading(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const days = Math.round((dayOf(now) - dayOf(at)) / 86_400_000);
  // A clock that is off can put a mail in tomorrow: it is the newest there is, so it is today's.
  if (days <= 0) return "Today";
  return days === 1 ? "Yesterday" : formatDate(iso);
}

export const mailTime = (iso: string) => formatClockIso(iso);

/** A piece of a mail's text: words, or a web address that can be opened. */
export interface TextPiece {
  text: string;
  href: string | null;
}

const ADDRESS = /https?:\/\/[^\s<>"“”]+/gi;

/** A mail's text with the web addresses that stand in it cut out, so that each can be a link to
 *  exactly what it says. A full stop or a closing bracket after an address belongs to the sentence. */
export function textPieces(text: string): TextPiece[] {
  const out: TextPiece[] = [];
  let from = 0;
  for (const hit of text.matchAll(ADDRESS)) {
    let href = hit[0].replace(/[.,;:!?'’]+$/, "");
    if (href.endsWith(")") && !href.includes("(")) href = href.slice(0, -1);
    if (hit.index > from) out.push({ text: text.slice(from, hit.index), href: null });
    out.push({ text: href, href });
    from = hit.index + href.length;
  }
  if (from < text.length) out.push({ text: text.slice(from), href: null });
  return out;
}

/** Where an account's mail is read when PM can't show all of a mail. */
export const MAIL_PROVIDER: Record<MailAccount["provider"], string> = {
  icloud: "iCloud Mail",
  gmail: "Gmail",
  outlook: "Outlook",
};

/** Whether a read failed because the user's Google project hasn't the Gmail API on (`gmail::API_OFF`). */
export const gmailApiOff = (error: string | null | undefined) =>
  /Gmail API isn.t turned on/i.test(error ?? "");

/** One mailbox's state on its row in Settings. */
export const mailboxState = (m: Pick<MailAccount, "live" | "last_synced_at">): string =>
  m.live.reading && m.live.more
    ? "Copying your mail…"
    : (m.live.error ??
      (m.last_synced_at ? `Last read ${formatWhen(m.last_synced_at)}` : "Not read yet"));

/** The labels a row still has to name: not the one that is open, nor the folder it names already. */
export const labelsToShow = (
  row: Pick<MailRow, "labels" | "folder">,
  withFolder: boolean,
  openLabel: string | null,
): string[] => row.labels.filter((l) => l !== openLabel && !(withFolder && l === row.folder));

/** The line beside the search: what PM is doing with the mailboxes, the worst first. */
export function statusLine(accounts: readonly MailAccount[]): string {
  const live = accounts.filter((a) => !a.needs_reconnect);
  if (live.length === 0) return "";
  if (live.some((a) => a.live.reading))
    return live.some((a) => a.live.reading && a.live.more)
      ? "Copying your mail…"
      : "Checking for new mail…";
  if (live.some((a) => a.live.offline)) return "Offline";
  if (live.some((a) => a.live.error)) return "The last check didn’t finish";
  const times = live.map((a) => a.last_synced_at).filter((t): t is string => t !== null);
  if (times.length < live.length) return "Not read yet";
  // The one that waits longest says how old what is on screen can be.
  return `Checked ${formatWhen(times.sort()[0])}`;
}

/** Which inbox a mail came to: always said where more than one account is listed. The folder is said
 *  where a list goes past the inboxes. */
export function whereWords(
  row: Pick<MailRow, "source_id" | "folder">,
  accounts: readonly MailAccount[],
  withFolder: boolean,
): string {
  const account = accounts.find((a) => a.source_id === row.source_id);
  const address = accounts.length > 1 ? (account?.address ?? "") : "";
  const folder = withFolder ? row.folder : "";
  return [address, folder].filter(Boolean).join(", ");
}
