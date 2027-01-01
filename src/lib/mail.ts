// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Mail tab says and how it cuts up what it shows, as pure functions. A mail's words are its
// sender's: they are only ever split into plain strings here, never turned into markup.

import { inEnglish } from "./said";
import { formatClockIso, formatDate, formatNumber, formatWhen } from "./format";
import { folderEnd } from "./mailFolders";
import type { MailAccount, MailFiled, MailFolder, MailGuess, MailParty, MailRow } from "./types";
import { say, sayCount } from "../kit/lib/words";

/** Who a mail is from, for a list: their name, else their address. */
export const partyName = (p: MailParty) => p.name || p.address || say("Unknown sender");

/** Everybody a mail went to, by name and address. */
export const partyWords = (p: MailParty) =>
  p.name && p.address ? `${p.name} <${p.address}>` : p.name || p.address;

export const subjectWords = (subject: string) => subject || say("(no subject)");

const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** The heading a mail stands under: Today, Yesterday, or its date. */
export function dayHeading(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const days = Math.round((dayOf(now) - dayOf(at)) / 86_400_000);
  // A clock that is off can put a mail in tomorrow: it is the newest there is, so it is today's.
  if (days <= 0) return say("Today");
  return days === 1 ? say("Yesterday") : formatDate(iso);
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
  server: say("your mailbox"),
};

/** Whether a read failed because the user's Google project hasn't the Gmail API on (`gmail::API_OFF`). */
export const gmailApiOff = (error: string | null | undefined) =>
  /Gmail API isn.t turned on/i.test(inEnglish(error ?? ""));

/** `about 25 minutes`, `about 2 hours`. */
function roughly(minutes: number): string {
  if (minutes < 90)
    return minutes <= 1 ? say("about a minute") : say("about {minutes} minutes", { minutes });
  return say("about {round} hours", { round: Math.round(minutes / 60) });
}

/** How far the first copy of the mailboxes is, all together. Null when nothing is being copied. */
export function copyingNow(
  accounts: readonly Pick<MailAccount, "live">[],
): { part: number; words: string } | null {
  const now = accounts.flatMap((a) => (a.live.copying && a.live.reading ? [a.live.copying] : []));
  const of = now.reduce((n, c) => n + c.of, 0);
  const have = now.reduce((n, c) => n + c.have, 0);
  if (of === 0 || have >= of) return null;
  // They are copied side by side: the slowest says when it is done.
  const left = now.map((c) => (c.have >= c.of ? 0 : c.minutes_left));
  const minutes = left.some((m) => m === null) ? null : Math.max(...left.map((m) => m ?? 0));
  const time = minutes === null ? "" : say(", {minutes} left", { minutes: roughly(minutes) });
  return {
    part: have / of,
    words: say("{have} of {of} mails copied{time}", {
      have: formatNumber(have),
      of: formatNumber(of),
      time,
    }),
  };
}

/** One mailbox's state on its row in Settings. */
export const mailboxState = (m: Pick<MailAccount, "live" | "last_synced_at">): string =>
  m.live.reading && (m.live.more || copyingNow([m]))
    ? (copyingNow([m])?.words ?? say("Copying your mail…"))
    : (m.live.error ??
      (m.last_synced_at
        ? say("Last read {lastSyncedAt}", { lastSyncedAt: formatWhen(m.last_synced_at) })
        : say("Not read yet")));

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
    return live.some((a) => a.live.reading && a.live.more) || copyingNow(live)
      ? say("Copying your mail…")
      : say("Checking for new mail…");
  if (live.some((a) => a.live.offline)) return say("Offline");
  if (live.some((a) => a.live.error)) return say("The last check didn’t finish");
  const last = lastChecked(live);
  return last === null ? say("Not read yet") : say("Checked {last}", { last: formatWhen(last) });
}

/** When PM last looked for new mail: of the account that waits longest, which says how old what is on
 *  screen can be. Null while one was never read. */
export function lastChecked(accounts: readonly MailAccount[]): string | null {
  const live = accounts.filter((a) => !a.needs_reconnect);
  const times = live.map((a) => a.last_synced_at).filter((t): t is string => t !== null);
  return times.length < live.length ? null : (times.sort()[0] ?? null);
}

/** What to say of mails PM went past. Null when there are none. */
export function leftOutWords(account: MailAccount): string | null {
  const left = account.live.left_out;
  if (!left) return null;
  return sayCount(
    left.mails,
    "PM couldn’t read {n} mail (code {code}). It is still in Gmail.",
    "PM couldn’t read {n} mails (code {code}). They are still in Gmail.",
    { code: left.code },
  );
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

/** The folders of an account that mail can be filed in. */
export const filingFolders = (account: MailAccount | undefined): MailFolder[] =>
  account?.folders.filter((f) => f.role === "other" || f.role === "archive") ?? [];

/** Where an account's mail goes to be out of the inbox and in no other folder. Gmail has no folder for
 *  that: such a mail is only in All mail. */
export const archiveOf = (account: MailAccount | undefined): MailFolder | undefined =>
  account?.folders.find((f) => f.role === (account.provider === "gmail" ? "all" : "archive"));

/** The folders a typed name finds: those of mail like this one first, then by name. A folder is found by
 *  any part of its name, one whose name begins that way before the rest. */
export function foldersFor(
  folders: readonly MailFolder[],
  typed: string,
  likely: readonly number[] = [],
): MailFolder[] {
  const words = typed.trim().toLowerCase();
  const rank = (f: MailFolder) => {
    const at = likely.indexOf(f.id);
    if (at >= 0) return at;
    // Back to the inbox is the way out of a wrong folder, so it isn't looked for among the rest.
    return f.role === "inbox" ? likely.length : likely.length + 1;
  };
  const begins = (f: MailFolder) => {
    const name = f.name.toLowerCase();
    return name.startsWith(words) || name.includes(`/${words}`) ? 0 : 1;
  };
  return folders
    .filter((f) => f.name.toLowerCase().includes(words))
    .sort(
      (a, b) =>
        begins(a) - begins(b) ||
        rank(a) - rank(b) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }),
    );
}

/** Why PM expects a mail in a folder. */
export function guessWords(guess: MailGuess): string {
  if (guess.own)
    return guess.like === "subject"
      ? say("You put mail like this there before.")
      : say("You put mail from this sender there before.");
  return guess.like === "company"
    ? say("Other mail from this company is there.")
    : say("Other mail from this sender is there.");
}

const mails = (n: number) => sayCount(n, "{n} mail", "{n} mails");

/** What a press was for. */
export type FiledAs = "moved" | "archived" | "binned";

/** What a press did, in a line. `folder` is where to, when it was one folder: by the end of its name, or
 *  `whole`. */
export function filedWords(
  done: MailFiled,
  to: string | null,
  as: FiledAs = "moved",
  whole = false,
): string {
  const folder = to === null || whole ? to : folderEnd(to);
  const said: string[] = [];
  const moved = done.moved.length;
  if (moved > 0 && as === "archived")
    said.push(moved === 1 ? say("Archived.") : say("Archived {moved}.", { moved: mails(moved) }));
  else if (moved > 0 && as === "binned")
    said.push(
      moved === 1
        ? say("Moved to the bin.")
        : say("Moved {moved} to the bin.", { moved: mails(moved) }),
    );
  else if (moved > 0)
    said.push(
      folder && moved === 1
        ? say("Moved to {folder}.", { folder })
        : folder
          ? say("Moved {moved} to {folder}.", { moved: mails(moved), folder })
          : say("Moved {moved}.", { moved: mails(moved) }),
    );
  if (done.missing > 0)
    said.push(
      say("{missing} had already been moved somewhere else.", { missing: mails(done.missing) }),
    );
  if (done.stopped) said.push(done.stopped);
  return said.join(" ") || say("Nothing to move.");
}
