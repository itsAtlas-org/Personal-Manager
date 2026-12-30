// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether the assistant may read an account's mail (#1498): asked once for each, and changed in Settings,
// where the account is.

import { letAssistantReadMail } from "../../lib/ipc";
import type { MailAccount } from "../../lib/types";
import { useBusyRun } from "../../lib/useBusyRun";
import { Button, Callout } from "../ui";

/** The question. PM's copy says when it was answered. */
export function AssistantLeave({ account }: { account: MailAccount }) {
  const { busy, error, run } = useBusyRun();
  const say = (reads: boolean) =>
    void run("asking", () => letAssistantReadMail(account.source_id, reads));
  return (
    <div className="flex flex-col gap-2" data-help="mail-assistant">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-72 text-sm text-ink2">
          May the assistant read the mail of {account.address}? It does when you ask it to write a
          mail or ask something your mail may answer. What it reads then goes to the model you chose
          for it. Chats still ask you first.
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => say(true)}>
            Allow
          </Button>
          <Button size="sm" disabled={busy !== null} onClick={() => say(false)}>
            Don&rsquo;t allow
          </Button>
        </div>
      </div>
      {error !== null && <Callout as="p">{error}</Callout>}
    </div>
  );
}

/** In Settings, beside the account: change the answer. */
export function AssistantReads({ account }: { account: MailAccount }) {
  const { busy, error, run } = useBusyRun();
  const reads = account.assistant === true;
  return (
    <Button
      variant="tertiary"
      size="sm"
      disabled={busy !== null}
      data-help="mail-assistant"
      aria-label={
        reads
          ? `Stop the assistant reading the mail of ${account.address}`
          : `Let the assistant read the mail of ${account.address}`
      }
      title={error ?? undefined}
      onClick={() => void run("assistant", () => letAssistantReadMail(account.source_id, !reads))}
    >
      {error !== null
        ? "Try again"
        : reads
          ? "Stop the assistant reading it"
          : "Let the assistant read it"}
    </Button>
  );
}
