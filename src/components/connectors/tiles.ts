// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a mailbox and a contacts account stand, in the few words a tile has room for. Shared by the
// providers, so the same state reads the same whoever it comes from.

import { changesWords, needsReconnect } from "../../lib/contactsWords";
import type { ContactsAccount, ContactsSyncStatus, MailAccount } from "../../lib/types";
import { syncItem, type SyncItem } from "../../lib/syncQueue";
import type { ServiceTile } from "./AccountCard";

export type TileState = Pick<ServiceTile, "status" | "tone">;

const MAIL_NAMES = {
  gmail: "Gmail",
  outlook: "Outlook Mail",
  icloud: "iCloud Mail",
  server: "Email",
} as const;

/** A mailbox's "Sync now": none while PM can't sign in. */
export const mailSync = (a: MailAccount): SyncItem | undefined =>
  a.needs_reconnect
    ? undefined
    : syncItem("mail", a.source_id, `${MAIL_NAMES[a.provider]} (${a.address})`);

const CONTACTS = {
  google: ["google-contacts", "Google Contacts"],
  microsoft: ["outlook-contacts", "Outlook Contacts"],
  icloud: ["icloud-contacts", "iCloud Contacts"],
} as const;

/** A contacts account's "Sync now": none for one that was copied once, is paused or is signed out. */
export function contactsSync(
  a: ContactsAccount,
  s: ContactsSyncStatus | undefined,
): SyncItem | undefined {
  if (a.mode !== "live" || a.paused_since !== null || needsReconnect(a, s)) return undefined;
  const [service, name] = CONTACTS[a.provider as keyof typeof CONTACTS];
  return syncItem(service, a.email, `${name} (${a.email})`);
}

export function mailTile(a: MailAccount): TileState {
  if (a.needs_reconnect) return { status: "Signed out", tone: "attention" };
  if (a.live.reading && a.live.more) return { status: "Copying…", tone: "busy" };
  if (a.live.error) return { status: "Needs a look", tone: "attention" };
  if (a.live.offline) return { status: "Offline", tone: "quiet" };
  return a.last_synced_at
    ? { status: "Up to date", tone: "ok" }
    : { status: "Not read yet", tone: "quiet" };
}

export function contactsTile(a: ContactsAccount, s: ContactsSyncStatus | undefined): TileState {
  const changes = s?.changes_to_check ?? 0;
  if (needsReconnect(a, s)) return { status: "Signed out", tone: "attention" };
  if (a.mode === null) return { status: "Not syncing", tone: "quiet" };
  if (s?.error) return { status: "Needs a look", tone: "attention" };
  if (a.sending === "needs_consent" && a.paused_since === null)
    return { status: "Needs permission", tone: "attention" };
  if (changes > 0) return { status: changesWords(changes), tone: "attention" };
  if (s?.syncing) return { status: "Syncing…", tone: "busy" };
  if (a.mode === "once") return { status: "Copied once", tone: "ok" };
  return a.paused_since !== null
    ? { status: "Paused", tone: "quiet" }
    : { status: a.sending === "on" ? "In sync both ways" : "In sync", tone: "ok" };
}
