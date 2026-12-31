// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the open mail stands in its conversation, in one line over it, and the way to the mails before and
// after it, the person's own among them.

import type { MailRow } from "../../lib/types";
import { Button } from "../ui";
import { say } from "../../kit/lib/words";

export function MailTalk({
  mails,
  openId,
  onOpen,
}: {
  /** The oldest first. */
  mails: readonly MailRow[];
  openId: number;
  onOpen: (id: number) => void;
}) {
  const at = mails.findIndex((m) => m.id === openId);
  if (at < 0) return null;
  // Not `disabled` at the ends, as that would drop the keyboard's focus.
  const step = (words: string, to: MailRow | undefined) => (
    <Button
      size="xs"
      variant="tertiary"
      aria-disabled={to === undefined || undefined}
      className="aria-disabled:cursor-default aria-disabled:text-faint aria-disabled:hover:text-faint"
      onClick={() => to && onOpen(to.id)}
    >
      {words}
    </Button>
  );
  return (
    <div
      role="group"
      aria-label={say("Conversation")}
      data-help="mail-stack"
      className="-mb-4 flex items-center gap-1 px-6 pt-3 text-xs text-ink3"
    >
      <span className="mr-1">
        {say("Mail {x} of {n} in this conversation", { x: at + 1, n: mails.length })}
      </span>
      {step(say("Older"), mails[at - 1])}
      {step(say("Newer"), mails[at + 1])}
    </div>
  );
}
