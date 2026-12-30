// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What one contacts account does with its lists (Google's groups, iCloud's lists, Outlook's categories), which are PM's
// labels. A Keep in sync account has three choices; a Copy once account has two, applied by its next
// copy.

import {
  copyListsWords,
  listsCopiedWords,
  listsIntro,
  listsTitle,
  listsWords,
} from "../lib/contactsWords";
import type { ContactsAccount, ContactsListsMode } from "../lib/types";
import { Button, RadioChoice } from "./ui";

export function ContactsListsChoice({
  account: a,
  busy,
  onChoose,
}: {
  account: ContactsAccount;
  busy: boolean;
  onChoose: (mode: ContactsListsMode) => void;
}) {
  const live = a.mode === "live";
  const paused = a.paused_since !== null;
  const { mode, copied } = a.lists;
  // The two providers' rows at one address must not share a radio group.
  const name = `contacts-lists-${a.provider}-${a.email}`;
  // A Copy once account has no "once" of its own: a choice left over from Keep in sync copies the
  // lists with the contacts.
  const current = !live && mode === "once" ? "keep" : mode;
  const words = listsWords(a.provider);
  // Copying is last: an arrow key chooses the radio it lands on, so a choice that starts something
  // must not lie on the way between the other two.
  const values = live ? (["keep", "off", "once"] as const) : (["keep", "off"] as const);
  const cantCopy = busy || copied === null;
  return (
    <fieldset className="mt-2 flex flex-col">
      <legend className="text-sm text-ink2">{listsTitle(a.provider)}</legend>
      <p className="text-xs text-ink4">
        {listsIntro(a.provider)}
        {!live && " Your choice applies the next time PM copies your contacts."}
        {live && paused && " A new choice takes effect when Sync is on."}
      </p>
      {values.map((value) => {
        const said = live
          ? words[value]
          : copyListsWords(a.provider)[value === "off" ? "off" : "keep"];
        return (
          <RadioChoice
            key={value}
            name={name}
            value={value}
            current={current}
            onSelect={onChoose}
            label={said.label}
            detail={said.detail}
            disabled={false}
            // Not `disabled`: the question about waiting changes gives focus back to the choice.
            busy={busy}
          />
        );
      })}
      {live && mode === "once" && (
        <div className="flex flex-wrap items-center gap-2 px-2">
          <p className="text-xs text-ink3">{listsCopiedWords(copied, paused, a.provider)}</p>
          {/* Stays while the copy it asked for is on its way, aria-disabled with clicks ignored and
              not `disabled`: pressing it must not drop keyboard focus to the page. */}
          <Button
            size="xs"
            variant="secondary"
            aria-busy={cantCopy || undefined}
            aria-disabled={cantCopy || undefined}
            className="aria-busy:cursor-progress"
            onClick={() => {
              if (!cantCopy) onChoose("once");
            }}
          >
            {copied ? "Copy again" : "Copy now"}
          </Button>
        </div>
      )}
    </fieldset>
  );
}
