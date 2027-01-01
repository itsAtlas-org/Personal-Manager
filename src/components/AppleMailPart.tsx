// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail part of one Apple account's block: turn it on, when PM last read it, remove it. The mail is
// in the Mail tab, and so is filing it, so there is nothing to choose here.

import type { Ref } from "react";
import { mailboxState } from "../lib/mail";
import type { MailAccount } from "../lib/types";
import { AssistantReads } from "./mail/AssistantLeave";
import { StopSending } from "./mail/StopSending";
import { PartBar } from "./connectors/ServiceParts";
import { MailSync } from "./connectors/SyncButton";
import { Button } from "./ui";
import { say } from "../kit/lib/words";

export function AppleMailPart({
  untitled = false,
  on,
  signedOut,
  mailbox,
  busy,
  offersReconnect,
  partRef,
  onTurnOn,
  onReconnect,
  onRemove,
}: {
  /** The page around it says what it is. */
  untitled?: boolean;
  /** The Apple ID has a Mail row. */
  on: boolean;
  /** PM has no password Apple takes for the account. */
  signedOut: boolean;
  /** Its mailbox, once read. */
  mailbox: MailAccount | undefined;
  busy: boolean;
  /** No other part of the account shows Reconnect: one password, one button. */
  offersReconnect: boolean;
  /** The part itself, for focus to come back to after an action. */
  partRef: Ref<HTMLDivElement>;
  onTurnOn: () => void;
  onReconnect: () => void;
  onRemove: () => void;
}) {
  const state = mailbox ? mailboxState(mailbox) : null;
  return (
    <div
      ref={partRef}
      role="group"
      aria-label={say("Mail")}
      tabIndex={-1}
      className="conn-part"
      data-help="settings-apple-mail"
    >
      {!untitled && <h4 className="text-sm font-semibold text-ink">{say("Mail")}</h4>}
      {!on ? (
        <PartBar
          status={say(
            "PM can show this account’s iCloud Mail, and file it when you press a folder.",
          )}
        >
          <Button size="sm" variant="secondary" disabled={busy} onClick={onTurnOn}>
            {say("Turn on Mail")}
          </Button>
        </PartBar>
      ) : (
        <>
          <PartBar
            status={
              signedOut ? (
                <span className="text-st-due">
                  {say(
                    "PM can’t sign in to iCloud Mail. Reconnect with a new app-specific password. The mail already here is kept.",
                  )}
                </span>
              ) : (
                state
              )
            }
          >
            {signedOut
              ? offersReconnect && (
                  <Button size="sm" variant="secondary" disabled={busy} onClick={onReconnect}>
                    {say("Reconnect")}
                  </Button>
                )
              : mailbox && <MailSync account={mailbox} disabled={busy} />}
            {mailbox && <StopSending account={mailbox} />}
            {mailbox && <AssistantReads account={mailbox} />}
            <Button
              variant="tertiary"
              size="sm"
              disabled={busy}
              onClick={onRemove}
              className="hover:text-st-due"
            >
              {say("Remove mail")}
            </Button>
          </PartBar>
          <p className="mt-2 text-xs text-ink3">
            {say(
              "{x}PM moves mail only when you file or delete it, sends only what you press Send on, and never deletes any for good.",
              { x: mailbox && `${mailbox.address}. ` },
            )}
          </p>
        </>
      )}
    </div>
  );
}
