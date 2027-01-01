// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a mailbox and a contacts account stand, in the few words a tile has room for. Shared by the
// providers, so the same state reads the same whoever it comes from.

import { changesWords, needsReconnect } from "../../lib/contactsWords";
import type {
  ContactsAccount,
  ContactsSyncStatus,
  HealthAccount,
  MailAccount,
} from "../../lib/types";
import { syncItem, type SyncItem } from "../../lib/syncQueue";
import type { ServiceTile } from "./AccountCard";
import { say } from "../../kit/lib/words";

export type TileState = Pick<ServiceTile, "status" | "tone">;

const MAIL_NAMES = {
  gmail: "Gmail",
  outlook: say("Outlook Mail"),
  icloud: "iCloud Mail",
  server: say("Email"),
} as const;

/** A mailbox's "Sync now": none while PM can't sign in. */
export const mailSync = (a: MailAccount): SyncItem | undefined =>
  a.needs_reconnect
    ? undefined
    : syncItem("mail", a.source_id, `${MAIL_NAMES[a.provider]} (${a.address})`);

const CONTACTS = {
  google: ["google-contacts", "Google Contacts"],
  microsoft: ["outlook-contacts", say("Outlook Contacts")],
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
  if (a.needs_reconnect) return { status: say("Signed out"), tone: "attention" };
  if (a.live.reading && a.live.more) return { status: say("Copying…"), tone: "busy" };
  if (a.live.error) return { status: say("Needs a look"), tone: "attention" };
  if (a.live.offline) return { status: say("Offline"), tone: "quiet" };
  return a.last_synced_at
    ? { status: say("Up to date"), tone: "ok" }
    : { status: say("Not read yet"), tone: "quiet" };
}

/** A Google Health account's "Sync now": none while PM is signed out. */
export const healthSync = (a: HealthAccount): SyncItem | undefined =>
  a.needs_reconnect ? undefined : syncItem("health", a.email, `Google Health (${a.email})`);

export function healthTile(a: HealthAccount): TileState {
  if (a.needs_reconnect) return { status: say("Signed out"), tone: "attention" };
  if (a.reading && !a.whole) return { status: say("Copying…"), tone: "busy" };
  if (a.error) return { status: say("Needs a look"), tone: "attention" };
  return a.last_synced_at
    ? { status: say("Up to date"), tone: "ok" }
    : { status: say("Not read yet"), tone: "quiet" };
}

export function contactsTile(a: ContactsAccount, s: ContactsSyncStatus | undefined): TileState {
  const changes = s?.changes_to_check ?? 0;
  if (needsReconnect(a, s)) return { status: say("Signed out"), tone: "attention" };
  if (a.mode === null) return { status: say("Not syncing"), tone: "quiet" };
  if (s?.error) return { status: say("Needs a look"), tone: "attention" };
  if (a.sending === "needs_consent" && a.paused_since === null)
    return { status: say("Needs permission"), tone: "attention" };
  if (changes > 0) return { status: changesWords(changes), tone: "attention" };
  if (s?.syncing) return { status: say("Syncing…"), tone: "busy" };
  if (a.mode === "once") return { status: say("Copied once"), tone: "ok" };
  return a.paused_since !== null
    ? { status: say("Paused"), tone: "quiet" }
    : { status: a.sending === "on" ? say("In sync both ways") : say("In sync"), tone: "ok" };
}
