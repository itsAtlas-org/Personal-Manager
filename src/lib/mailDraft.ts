// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page knows of a mail being written, as pure functions. What goes out, and to whom, is worked
// out in Rust (mail/outbox.rs); the page shows that and nothing of its own.

import { partyName, subjectWords } from "./mail";
import type { MailAccount, MailDraft, MailDraftEdit, MailDraftKind, MailParty } from "./types";
import { say } from "../kit/lib/words";

export const KIND_WORDS: Record<MailDraftKind, string> = {
  new: say("New mail"),
  reply: say("Reply"),
  reply_all: say("Reply to all"),
  forward: say("Forward"),
};

export const editOf = (d: MailDraft): MailDraftEdit => ({
  source_id: d.source_id,
  from_name: d.from_name,
  to: d.to,
  cc: d.cc,
  bcc: d.bcc,
  subject: d.subject,
  text: d.text,
  quoted: d.quote !== null,
});

/** Whether nobody wrote anything into a draft yet, so that closing it leaves nothing behind. `edit` is
 *  what it is now, `first` what it was when it was opened. */
export function isUntouched(
  kind: MailDraftKind,
  first: MailDraftEdit,
  edit: MailDraftEdit,
): boolean {
  if (edit.text.trim() !== "" || first.text.trim() !== "") return false;
  if (kind === "new" || kind === "forward")
    return (
      edit.to.length + edit.cc.length + edit.bcc.length === 0 && edit.subject === first.subject
    );
  return JSON.stringify({ ...edit, from_name: "" }) === JSON.stringify({ ...first, from_name: "" });
}

/** A draft in the list of what isn't sent: whom it is to, and what it is about. */
export function draftWords(d: MailDraft): { who: string; what: string } {
  const all = [...d.to, ...d.cc, ...d.bcc];
  const who =
    all.length === 0
      ? say("To nobody yet")
      : all.length === 1
        ? say("To {name}", { name: partyName(all[0]) })
        : say("To {name} and {x} more", { name: partyName(all[0]), x: all.length - 1 });
  return { who, what: subjectWords(d.subject.trim()) };
}

/** Which account a new mail starts from: the inbox being looked at, else the first that may send. PM can't
 *  send from a server the person named, so one of those only where there is nothing else. */
export const startsFrom = (accounts: readonly MailAccount[], only: string | null) => {
  const could = accounts.filter((a) => a.provider !== "server");
  return (
    could.find((a) => a.source_id === only) ??
    could.find((a) => a.can_send && !a.needs_reconnect) ??
    could[0] ??
    accounts[0]
  );
};

/** Whether a mail has anybody but the person and its sender, so that Reply all is another thing. */
export function hasOthers(
  from: MailParty,
  people: readonly MailParty[],
  accounts: readonly MailAccount[],
): boolean {
  const known = new Set(
    [from.address, ...accounts.flatMap((a) => [a.address, a.owner])].map((a) => a.toLowerCase()),
  );
  return people.some((p) => p.address !== "" && !known.has(p.address.toLowerCase()));
}
