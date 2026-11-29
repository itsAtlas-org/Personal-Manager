// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// P2's tick: "Also delete them from Google Contacts". Off by default, and only ever drawn by a
// caller that has checked the person has a linked Google source on an account PM is sending for.
// A tick is the user's own say-so (I-16): nothing in PM ticks it for them.

import { useId } from "react";
import { DELETE_TICK } from "../../lib/contactsWords";

export function GoogleDeleteTick({
  checked,
  onChange,
  disabled,
  accounts,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  /** The accounts it would delete from, named under the tick so it is never a blind choice. */
  accounts: readonly string[];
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
          {DELETE_TICK}
          {accounts.length > 0 && (
            <span className="block text-xs text-ink3">
              Google keeps a deleted contact in its own Trash for 30 days. ({accounts.join(", ")})
            </span>
          )}
        </span>
      </label>
    </div>
  );
}
