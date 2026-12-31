// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mails that are written and not sent. They are in PM only, so not in the mailbox's own Drafts.

import { formatWhen } from "../../lib/format";
import { draftWords } from "../../lib/mailDraft";
import type { MailDraft } from "../../lib/types";
import { Button, Popover } from "../ui";
import { say } from "../../kit/lib/words";

export function NotSent({
  drafts,
  onOpen,
}: {
  drafts: readonly MailDraft[];
  onOpen: (draft: MailDraft) => void;
}) {
  if (drafts.length === 0) return null;
  const check = drafts.filter((d) => d.state === "unsure").length;
  return (
    <Popover
      align="right"
      ariaLabel={say("Mails that aren't sent")}
      trigger={({ open, toggle }) => (
        <Button size="sm" aria-expanded={open} data-help="mail-not-sent" onClick={toggle}>
          {check > 0
            ? say("Not sent ({n}), check {check}", { n: drafts.length, check })
            : say("Not sent ({n})", { n: drafts.length })}
        </Button>
      )}
    >
      {({ close }) => (
        <ul className="m-0 flex max-h-80 w-80 list-none flex-col overflow-y-auto p-1">
          {drafts.map((d) => {
            const { who, what } = draftWords(d);
            return (
              <li key={d.id}>
                <button
                  type="button"
                  className="flex w-full flex-col rounded-[var(--radius-sm)] px-2 py-1.5 text-left hover:bg-surface"
                  onClick={() => {
                    close();
                    onOpen(d);
                  }}
                >
                  <span className="w-full truncate text-sm text-ink">{what}</span>
                  <span className="w-full truncate text-xs text-ink3">
                    {who} · {formatWhen(d.changed_at)}
                  </span>
                  {d.state !== "draft" && (
                    <span className="text-xs text-st-due">
                      {d.state === "sending" ? say("On its way") : say("It may have been sent")}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Popover>
  );
}
