// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a mailbox and a contacts account stand, in the few words a tile has room for. Shared by the
// providers, so the same state reads the same whoever it comes from.

import { changesWords, needsReconnect } from "../../lib/contactsWords";
import type { ContactsAccount, ContactsSyncStatus, MailAccount } from "../../lib/types";
import type { ServiceTile } from "./AccountCard";

export type TileState = Pick<ServiceTile, "status" | "tone">;

export function mailTile(a: MailAccount): TileState {
  if (a.needs_reconnect) return { status: "Signed out", tone: "attention" };
  if (a.live.reading && a.live.more) return { status: "Copying…", tone: "busy" };
  if (a.live.error) return { status: "Needs a look", tone: "attention" };
  if (a.live.offline) return { status: "Offline", tone: "quiet" };
  return a.last_synced_at
    ? { status: "Up to date", tone: "ok" }
    : { status: "Not read yet", tone: "quiet" };
}

/** `busy` is what the block around it is doing, as `sync:<address>`. */
export function contactsTile(
  a: ContactsAccount,
  s: ContactsSyncStatus | undefined,
  busy: string | null,
): TileState {
  const changes = s?.changes_to_check ?? 0;
  if (needsReconnect(a, s)) return { status: "Signed out", tone: "attention" };
  if (a.mode === null) return { status: "Not syncing", tone: "quiet" };
  if (s?.error) return { status: "Needs a look", tone: "attention" };
  if (a.sending === "needs_consent" && a.paused_since === null)
    return { status: "Needs permission", tone: "attention" };
  if (changes > 0) return { status: changesWords(changes), tone: "attention" };
  if (busy === `sync:${a.email}` || s?.syncing) return { status: "Syncing…", tone: "busy" };
  if (a.mode === "once") return { status: "Copied once", tone: "ok" };
  return a.paused_since !== null
    ? { status: "Paused", tone: "quiet" }
    : { status: a.sending === "on" ? "In sync both ways" : "In sync", tone: "ok" };
}
