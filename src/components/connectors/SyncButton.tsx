// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Sync now", wherever it stands on Settings → Connectors: every one of them puts its thing in the one
// queue and says how far that is.

import { enqueueSync, syncPhase, useSyncQueue, type SyncItem } from "../../lib/syncQueue";
import type { MailAccount } from "../../lib/types";
import { Button, cn } from "../ui";
import { mailSync } from "./tiles";
import { say } from "../../kit/lib/words";

/** The sign for a sync, turning while one runs. */
export const SyncGlyph = ({ turning = false }: { turning?: boolean }) => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden
    className={cn("h-4 w-4 shrink-0", turning && "motion-safe:animate-spin")}
  >
    <path
      d="M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.3h-4.3M5.5 21v-4.3h4.3"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export function SyncButton({
  item,
  syncing = false,
  disabled = false,
  className,
}: {
  item: SyncItem;
  /** PM is syncing it already, whoever asked. */
  syncing?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const phase = syncPhase(useSyncQueue(), item.id);
  return (
    <Button
      size="sm"
      variant="secondary"
      className={className}
      disabled={disabled || syncing || phase !== null}
      onClick={() => enqueueSync([item])}
    >
      {syncing || phase === "running"
        ? say("Syncing…")
        : phase === "waiting"
          ? say("Queued")
          : say("Sync now")}
    </Button>
  );
}

/** A mailbox's, whoever's it is. */
export function MailSync({ account, disabled }: { account: MailAccount; disabled: boolean }) {
  const item = mailSync(account);
  return item ? (
    <SyncButton item={item} syncing={account.live.reading} disabled={disabled} />
  ) : null;
}

/** The same as a sign alone, for where a tile or a row has no room for the words. */
export function SyncIconButton({
  items,
  label,
  className,
}: {
  items: SyncItem[];
  /** "Sync Google": what it does, for a screen reader and on hover. */
  label: string;
  className?: string;
}) {
  const queue = useSyncQueue();
  const phases = items.map((i) => syncPhase(queue, i.id));
  const running = phases.includes("running");
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      // Not `disabled`: it was just pressed, and a disabled button drops the focus.
      aria-disabled={phases.every((p) => p !== null) || undefined}
      className={cn("conn-sync", className)}
      onClick={() => enqueueSync(items)}
    >
      <SyncGlyph turning={running} />
    </button>
  );
}
