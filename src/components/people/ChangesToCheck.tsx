// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Changes to check (N)": everything a linked address book (Google Contacts, iCloud) left for the
// user to decide (spec 7.3, 7.4, 7.5). On the People tab it lists them all; on a person's record,
// that person's. Nothing resolves
// silently, however old: a field both sides changed (Keep PM's, Use Google's, and Keep both for a
// whole item), a contact deleted in Google (Keep in PM only, Move to Trash, Add back to Google), a
// label deleted in Google and a Google rename onto another label's name.
//
// Every answer goes through the contacts write hook (I-40); each only queues work, so the call
// returns at once and Google hears of it at the next pass. Values are third parties' text and are
// drawn as text only. When an answered row disappears and focus would fall to the page, it moves to
// the list itself, so a keyboard user is not sent back to the top.

import { useEffect, useRef, useState } from "react";
import {
  changeCount,
  changesHeading,
  conflictKey,
  conflictLine,
  fieldWords,
  keepPmWords,
  labelCollidesWords,
  labelDeletedWords,
  offersKeepBoth,
  turnOnWords,
  type SendGate,
} from "../../lib/contactsWords";
import { canSend, contactsBookName, providerName } from "../../lib/contactsProvider";
import { formatDateFull } from "../../lib/format";
import { errorWords } from "../../lib/people";
import type {
  ContactChange,
  ContactConflict,
  ContactConflictAnswer,
  ContactDeletedAnswer,
} from "../../lib/types";
import { Button, Callout } from "../ui";
import { useContactsWrites } from "./useContactsWrites";

/** How long after an answer a change in the list still counts as its result: the owner's re-read
 *  (a short debounce and three local reads) lands well inside it. */
const REFOCUS_WINDOW_MS = 5000;

interface Props {
  /** What waits: the whole list on the People tab, one person's on their record. */
  changes: readonly ContactChange[];
  /** What an account waits for before PM sends for it: Keep PM's says when its value goes, or that it
   *  stays in PM, and Add back is off until it is `"open"`. */
  gateFor: (provider: string, acct: string) => SendGate;
  /** Name the person on each row: the People tab does, a record does not. */
  showPerson: boolean;
  /** An answer went through: the owner reads the state again. */
  onAnswered: () => void;
  /** The two ends of a refusal: the owner's own line. */
  onProblem?: (words: string) => void;
  /** Where it sits: a strip under the People header, or a block on a record. */
  className?: string;
}

export function ChangesToCheck({
  changes,
  gateFor,
  showPerson,
  onAnswered,
  onProblem,
  className = "border-b border-border px-4 py-3",
}: Props) {
  const writes = useContactsWrites();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const emptyRef = useRef<HTMLParagraphElement>(null);
  // Until when a change in the list is the answer's doing (0: none is). An answer that leaves the
  // list as it was (the reload landed the same rows) must not leave this armed for a later, unrelated
  // change to pull focus.
  const refocusUntil = useRef(0);
  // The last open question was answered here: the list is gone, so a quiet line stands in as the
  // place focus lands (and says so to a screen reader) instead of the page.
  const [answeredAll, setAnsweredAll] = useState(false);
  const total = changeCount(changes);

  // An answered row is gone: if focus fell to the page with it, it goes to the list.
  const signature = changes.map(rowKey).join("\n");
  useEffect(() => {
    const armed = Date.now() <= refocusUntil.current;
    refocusUntil.current = 0;
    if (!armed) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (listRef.current ?? emptyRef.current)?.focus();
  }, [signature]);
  // New questions after the list was emptied: the "nothing left" line has served its turn.
  const open = changes.length > 0;
  useEffect(() => {
    if (open) setAnsweredAll(false);
  }, [open]);

  if (changes.length === 0) {
    return answeredAll ? (
      <p ref={emptyRef} tabIndex={-1} role="status" className="sr-only outline-none">
        Nothing left to check
      </p>
    ) : null;
  }

  async function answer(write: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await write();
      refocusUntil.current = Date.now() + REFOCUS_WINDOW_MS;
      setAnsweredAll(true);
    } catch (err) {
      const words = errorWords(err);
      setProblem(words);
      onProblem?.(words);
    } finally {
      setBusy(false);
      onAnswered();
    }
  }

  return (
    <section aria-label={changesHeading(total)} data-help="people-changes" className={className}>
      <h3 className="text-sm font-semibold text-ink">{changesHeading(total)}</h3>
      {problem && (
        <Callout tone="danger" size="sm" className="mt-2">
          {problem}
        </Callout>
      )}
      <ul
        ref={listRef}
        tabIndex={-1}
        className="m-0 mt-2 flex list-none flex-col gap-3 p-0 outline-none"
      >
        {changes.map((c) => (
          <li key={rowKey(c)} className="flex flex-col gap-1.5 text-sm text-ink2">
            {c.kind === "conflicts" && (
              <>
                {showPerson && <p className="font-medium text-ink">{c.person_name}</p>}
                {/* One question per account: a person in two address books names which this is. */}
                <p className="text-xs text-ink3">
                  {contactsBookName(c.provider)} ({c.account})
                </p>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {c.conflicts.map((k) => (
                    <ConflictRow
                      key={conflictKey(k)}
                      conflict={k}
                      provider={c.provider}
                      gate={gateFor(c.provider, c.account)}
                      busy={busy}
                      onAnswer={(a) =>
                        void answer(() =>
                          writes.answerConflict(
                            c.source_id,
                            { field: k.field, item_key: k.item_key, attribute: k.attribute },
                            a,
                          ),
                        )
                      }
                    />
                  ))}
                </ul>
              </>
            )}
            {c.kind === "deleted" && (
              <DeletedRow
                name={showPerson ? c.person_name : null}
                account={c.account}
                provider={c.provider}
                at={c.deleted_at}
                gate={gateFor(c.provider, c.account)}
                busy={busy}
                onAnswer={(a) => void answer(() => writes.answerDeleted(c.source_id, a))}
              />
            )}
            {c.kind === "label_deleted" && (
              <>
                <p>
                  {labelDeletedWords(c.label_name, c.provider)}{" "}
                  <span className="text-xs text-ink3">({c.account})</span>
                </p>
                <div
                  role="group"
                  aria-label={`The label ${c.label_name}`}
                  className="flex flex-wrap gap-2"
                >
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      void answer(() =>
                        writes.answerLabelDeleted(
                          c.provider,
                          c.account,
                          c.label_id,
                          "delete_in_pm",
                        ),
                      )
                    }
                  >
                    Delete the label in PM
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      void answer(() =>
                        writes.answerLabelDeleted(
                          c.provider,
                          c.account,
                          c.label_id,
                          "keep_in_pm_only",
                        ),
                      )
                    }
                  >
                    Keep it in PM only
                  </Button>
                </div>
              </>
            )}
            {c.kind === "label_collides" && (
              <>
                <p>
                  {labelCollidesWords(c.google_name)}{" "}
                  {/* The provider too: one address can be a Google account and an Apple one. */}
                  <span className="text-xs text-ink3">
                    ({contactsBookName(c.provider)}, {c.account})
                  </span>
                </p>
                <div
                  role="group"
                  aria-label={`The label ${c.label_name} and ${c.google_name}`}
                  className="flex flex-wrap gap-2"
                >
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={busy}
                    onClick={() =>
                      void answer(() =>
                        writes.answerLabelCollision(
                          c.provider,
                          c.account,
                          c.label_id,
                          "keep_pm_name",
                        ),
                      )
                    }
                  >
                    Keep PM's name
                  </Button>
                  {c.can_merge && (
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={busy}
                      onClick={() =>
                        void answer(() =>
                          writes.answerLabelCollision(
                            c.provider,
                            c.account,
                            c.label_id,
                            "merge_them",
                          ),
                        )
                      }
                    >
                      Merge them
                    </Button>
                  )}
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function rowKey(c: ContactChange): string {
  switch (c.kind) {
    case "conflicts":
      return `c${c.source_id}:${c.conflicts.map(conflictKey).join(",")}`;
    case "deleted":
      return `d${c.source_id}`;
    case "label_deleted":
      return `ld${c.provider}:${c.account}:${c.label_id}`;
    case "label_collides":
      return `lc${c.provider}:${c.account}:${c.label_id}`;
  }
}

function ConflictRow({
  conflict,
  provider,
  gate,
  busy,
  onAnswer,
}: {
  conflict: ContactConflict;
  provider: string;
  gate: SendGate;
  busy: boolean;
  onAnswer: (a: ContactConflictAnswer) => void;
}) {
  return (
    <li className="flex flex-col gap-1">
      <p className="break-words">{conflictLine(conflict, provider)}</p>
      <div role="group" aria-label={fieldWords(conflict)} className="flex flex-wrap gap-2">
        <Button variant="secondary" size="xs" disabled={busy} onClick={() => onAnswer("keep_pm")}>
          {keepPmWords(gate)}
        </Button>
        <Button
          variant="secondary"
          size="xs"
          disabled={busy}
          onClick={() => onAnswer("use_google")}
        >
          {`Use ${providerName(provider)}'s`}
        </Button>
        {offersKeepBoth(conflict) && (
          <Button
            variant="secondary"
            size="xs"
            disabled={busy}
            onClick={() => onAnswer("keep_both")}
          >
            Keep both
          </Button>
        )}
      </div>
    </li>
  );
}

/** The deleted-in-Google message and its three answers: a row of the list, and a person's Sources row. */
export function DeletedRow({
  name,
  account,
  provider,
  at,
  gate,
  busy,
  onAnswer,
}: {
  name: string | null;
  account: string;
  provider: string;
  at: string | null;
  /** What to turn on before they can be added back. */
  gate: SendGate;
  busy: boolean;
  onAnswer: (a: ContactDeletedAnswer) => void;
}) {
  return (
    <>
      {name !== null && <p className="font-medium text-ink">{name}</p>}
      <p>
        This contact was deleted in {contactsBookName(provider)}
        {at ? ` on ${formatDateFull(at)}` : ""}. PM keeps them until you decide.{" "}
        <span className="text-xs text-ink3">({account})</span>
      </p>
      <div
        role="group"
        aria-label={`Deleted in ${providerName(provider)}: ${name ?? account}`}
        className="flex flex-wrap items-center gap-2"
      >
        <Button
          variant="secondary"
          size="xs"
          disabled={busy}
          onClick={() => onAnswer("keep_in_pm_only")}
        >
          Keep in PM only
        </Button>
        <Button
          variant="secondary"
          size="xs"
          disabled={busy}
          onClick={() => onAnswer("move_to_trash")}
        >
          Move to Trash
        </Button>
        {/* PM only reads iCloud: there is nothing to add them back with. */}
        {canSend(provider) && (
          <>
            <Button
              variant="secondary"
              size="xs"
              disabled={busy || gate !== "open"}
              onClick={() => onAnswer("add_back")}
            >
              Add back to Google
            </Button>
            {gate !== "open" && (
              <span className="text-xs text-ink3">{`${turnOnWords(gate)} to add back`}</span>
            )}
          </>
        )}
      </div>
    </>
  );
}
