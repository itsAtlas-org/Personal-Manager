// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail part of one Apple account's block: turn it on, when PM last read it, remove it. The mail is
// in the Mail tab, and so is filing it, so there is nothing to choose here.

import type { Ref } from "react";
import { mailboxState } from "../lib/mail";
import type { MailAccount } from "../lib/types";
import { StopSending } from "./mail/StopSending";
import { Button } from "./ui";

export function AppleMailPart({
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
      aria-label="Mail"
      tabIndex={-1}
      className="mt-3 border-t border-rule pt-2"
      data-help="settings-apple-mail"
    >
      <span className="text-sm text-ink2">Mail</span>
      {!on ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-xs text-ink3">
            PM can show this account&rsquo;s iCloud Mail, and file it when you press a folder.
          </p>
          <Button size="sm" variant="secondary" disabled={busy} onClick={onTurnOn}>
            Turn on Mail
          </Button>
        </div>
      ) : (
        <>
          {signedOut && (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 flex-1 text-xs text-st-due">
                PM can&rsquo;t sign in to iCloud Mail. Reconnect with a new app-specific password.
                The mail already here is kept.
              </p>
              {offersReconnect && (
                <Button size="sm" variant="secondary" disabled={busy} onClick={onReconnect}>
                  Reconnect
                </Button>
              )}
            </div>
          )}
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 text-xs text-ink4">
              {mailbox && `${mailbox.address}. `}
              {!signedOut && state && `${state}. `}PM moves mail only when you file it, sends only
              what you press Send on, and never deletes any.
            </p>
            <div className="flex flex-wrap gap-1">
              {mailbox && <StopSending account={mailbox} />}
              <Button variant="tertiary" size="sm" disabled={busy} onClick={onRemove}>
                Remove mail
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
