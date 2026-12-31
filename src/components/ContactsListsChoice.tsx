// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What one contacts account does with its lists (Google's groups, iCloud's lists, Outlook's categories), which are PM's
// labels. A Keep in sync account has three choices; a Copy once account has two, applied by its next
// copy.

import {
  copyListsWords,
  listsCopiedWords,
  listsIntro,
  listsShort,
  listsTitle,
  listsSentWords,
  listsWords,
} from "../lib/contactsWords";
import type { ContactsAccount, ContactsListsMode } from "../lib/types";
import { Button, Explain, RadioChoice } from "./ui";
import { say } from "../kit/lib/words";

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
  const short = listsShort(a.provider);
  // Copying is last: an arrow key chooses the radio it lands on, so a choice that starts something
  // must not lie on the way between the other two.
  const values = live ? (["keep", "off", "once"] as const) : (["keep", "off"] as const);
  const wordsOf = (value: ContactsListsMode) =>
    live ? words[value] : copyListsWords(a.provider)[value === "off" ? "off" : "keep"];
  const cantCopy = busy || copied === null;
  return (
    <fieldset className="conn-group">
      <legend className="flex items-center gap-1 text-sm text-ink2">
        {listsTitle(a.provider)}
        <Explain
          title={say("What can PM do with my {provider}?", {
            provider: listsTitle(a.provider).toLowerCase(),
          })}
        >
          <p>{listsIntro(a.provider)}</p>
          {values.map((value) => {
            const said = wordsOf(value);
            return (
              <p key={value}>
                <span className="font-medium text-ink">{said.label}</span>: {said.detail}
              </p>
            );
          })}
        </Explain>
      </legend>
      {!live && (
        <p className="text-xs text-ink3">
          {say("Your choice applies the next time PM copies your contacts.")}
        </p>
      )}
      {live && paused && (
        <p className="text-xs text-ink3">{say("A new choice takes effect when Sync is on.")}</p>
      )}
      <div className="conn-choices">
        {values.map((value) => (
          <RadioChoice
            key={value}
            name={name}
            value={value}
            current={current}
            onSelect={onChoose}
            label={wordsOf(value).label}
            detail={live ? short.live[value] : short.once[value === "off" ? "off" : "keep"]}
            disabled={false}
            // Not `disabled`: the question about waiting changes gives focus back to the choice.
            busy={busy}
          />
        ))}
      </div>
      {live && mode === "keep" && a.sending === "on" && (
        <p className="px-2 text-xs text-ink3">{listsSentWords(a.provider)}</p>
      )}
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
            {copied ? say("Copy again") : say("Copy now")}
          </Button>
        </div>
      )}
    </fieldset>
  );
}
