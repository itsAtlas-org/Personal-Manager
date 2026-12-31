// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// In Settings, where an account's mail is: take back that PM may send from it. Nothing for an account
// that was never turned on, which happens where the first mail is written (TurnOnSending.tsx).

import { letMailSend } from "../../lib/ipc";
import type { MailAccount } from "../../lib/types";
import { useBusyRun } from "../../lib/useBusyRun";
import { Button } from "../ui";
import { say } from "../../kit/lib/words";

export function StopSending({ account }: { account: MailAccount }) {
  const { busy, error, run } = useBusyRun();
  if (!account.can_send) return null;
  return (
    <Button
      variant="tertiary"
      size="sm"
      disabled={busy !== null}
      aria-label={say("Turn off sending from {address}", { address: account.address })}
      title={error ?? undefined}
      onClick={() => void run("sending", () => letMailSend(account.source_id, false))}
    >
      {error === null ? say("Turn off sending") : say("Try again to turn off sending")}
    </Button>
  );
}
