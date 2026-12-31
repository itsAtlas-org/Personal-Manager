// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Turn on everything" for a mailbox: a tick on the way in, and a button for one PM only reads, in Settings
// and wherever the Mail tab asks for one thing.

import { useId, type ReactNode } from "react";
import type { MailAccount } from "../../lib/types";
import { Button } from "../ui";
import { manyLeft, notAllowedYet } from "./allowMail";
import { say } from "../../kit/lib/words";

export function EverythingTick({
  checked,
  disabled,
  onChange,
  otherwise,
  ticked,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
  /** What linking asks for without it, and with it. */
  otherwise: string;
  ticked: string;
}) {
  const id = useId();
  return (
    <div data-help="mail-everything">
      <label className="flex items-center gap-2 text-sm text-ink2">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-describedby={id}
          onChange={(e) => onChange(e.currentTarget.checked)}
        />
        {say("Turn on everything")}
      </label>
      <p id={id} className="mt-1 text-xs text-ink3">
        {checked ? ticked : otherwise}
      </p>
    </div>
  );
}

const company = (a: MailAccount) => (a.provider === "gmail" ? "Google" : "Microsoft");

/** A linked mailbox's line in Settings, while something isn't allowed in it. */
export function WholeMailRow({
  account: a,
  busy,
  onTurnOn,
  children,
}: {
  account: MailAccount;
  busy: string | null;
  onTurnOn: () => void;
  /** Buttons that ask for one thing only. */
  children?: ReactNode;
}) {
  const left = notAllowedYet(a);
  if (a.needs_reconnect || !left) return null;
  return (
    <div className="conn-row" data-help="mail-everything">
      <div className="min-w-0 flex-1 basis-56">
        <span className="text-sm text-ink2">{say("What PM may do")}</span>
        <p className="text-xs text-ink3">
          {say("Not yet: {left}. {a} asks you once.", { left, a: company(a) })}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={busy !== null}
          aria-label={say("Turn on everything for {address}", { address: a.address })}
          onClick={onTurnOn}
        >
          {busy === `all:${a.owner}`
            ? say("Waiting for {a}…", { a: company(a) })
            : say("Turn on everything")}
        </Button>
        {children}
      </div>
    </div>
  );
}

/** Beside a button that asks for one thing, where it isn't the only one left. */
export function OrEverything({
  account,
  disabled,
  onTurnOn,
}: {
  account: MailAccount;
  disabled: boolean;
  onTurnOn: () => void;
}) {
  if (!manyLeft(account)) return null;
  return (
    <Button
      size="sm"
      disabled={disabled}
      title={say("Allow {account} at once", { account: notAllowedYet(account) })}
      onClick={onTurnOn}
    >
      {say("Turn on everything")}
    </Button>
  );
}
