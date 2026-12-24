// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Remove… for one contacts account, Google's or Apple's: one question with its two answers. Keeping
// each person's link is Stop syncing; forgetting the links too is the separate Forget command. The
// answers sit side by side because the difference between them is what matters: whether linking the
// account again matches everyone or brings them all in twice. Nobody is deleted by either.

import { useState } from "react";
import { REMOVE_KEEP, removeForget, removeIntro, removeTitle } from "../lib/contactsWords";
import type { ContactsAccount } from "../lib/types";
import { ConfirmDialog, RadioChoice } from "./ui";

/** Mounted only while the question is open, so each opening starts on keeping the links. */
export function ContactsRemoveDialog({
  account: a,
  helpId,
  calendarsKeepPassword = false,
  onRemove,
  onClose,
}: {
  /** The Apple ID's calendars are on, so its password stays. */
  calendarsKeepPassword?: boolean;
  account: ContactsAccount;
  helpId: string;
  onRemove: (forgetLinks: boolean) => void;
  onClose: () => void;
}) {
  // An account that isn't syncing has nothing left to stop: only its links can go.
  const canKeep = a.mode !== null;
  const [choice, setChoice] = useState<"keep" | "forget">(canKeep ? "keep" : "forget");
  const forget = removeForget(a.provider, !canKeep);
  return (
    <ConfirmDialog
      open
      title={removeTitle(a.email)}
      confirmLabel="Remove"
      danger={choice === "forget"}
      initialFocus="cancel"
      helpId={helpId}
      onConfirm={() => onRemove(choice === "forget")}
      onClose={onClose}
    >
      <p>
        {removeIntro(a.provider, a.email, a.mode === "live" || a.signed_in, calendarsKeepPassword)}
      </p>
      <fieldset className="mt-2 flex flex-col gap-1">
        <legend className="sr-only">What happens to each person&rsquo;s link?</legend>
        {canKeep && (
          <RadioChoice
            name="contacts-remove"
            value="keep"
            current={choice}
            onSelect={setChoice}
            label={REMOVE_KEEP.label}
            detail={REMOVE_KEEP.detail}
            disabled={false}
          />
        )}
        <RadioChoice
          name="contacts-remove"
          value="forget"
          current={choice}
          onSelect={setChoice}
          label={forget.label}
          detail={forget.detail}
          disabled={false}
        />
      </fieldset>
    </ConfirmDialog>
  );
}
