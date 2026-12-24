// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// P2's tick: "Also delete them from Google Contacts" (or iCloud Contacts), one for each account. Off
// by default, and only ever drawn by a caller that has checked the person has a linked contact on
// that account and PM is sending for it. A tick is the user's own say-so (I-16): nothing in PM ticks
// it for them.

import { useId } from "react";
import { deletedThereWords, deleteTickWords } from "../../lib/contactsWords";

export function DeleteThereTick({
  provider,
  account,
  one = false,
  checked,
  onChange,
  disabled,
}: {
  provider: string;
  /** They have another contact on the account, which this one says nothing of. */
  one?: boolean;
  /** The account it would delete from, named under the tick so it is never a blind choice. */
  account: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="mt-3">
      <label htmlFor={id} className="flex cursor-pointer items-start gap-2 text-sm text-ink2">
        <input
          id={id}
          type="checkbox"
          className="mt-0.5 accent-[var(--accent)]"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          {deleteTickWords(provider, one)}
          <span className="block text-xs text-ink3">
            {deletedThereWords(provider)} ({account})
          </span>
        </span>
      </label>
    </div>
  );
}
