// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Import…'s "From the mail you sent…" (#1725): whom the person writes to and doesn't have in People.
//
// PM looks when this opens and at no other time, only in the mail it has on this computer, and keeps no list of
// what it found: the window says so, and closing it forgets everybody. Nobody is ticked for the person, and only
// who they tick is saved. Somebody with a contact's name is asked about, never matched by itself.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { contactsBookName, type ContactProvider } from "../../lib/contactsProvider";
import { formatNumber, formatDate } from "../../lib/format";
import { addPeopleWrittenTo, peopleWrittenTo } from "../../lib/ipc";
import { errorWords } from "../../lib/people";
import type { PeopleImportResult, WrittenTo, WrittenToPick } from "../../lib/types";
import { say, sayCount, sayList } from "../../kit/lib/words";
import { Assign, Ticks, numbered, type Given } from "../imports/Ticks";
import { Button, Callout, Dialog } from "../ui";

type Row = WrittenTo["people"][number];

type Step =
  | { kind: "looking" }
  | { kind: "failed"; wrong: string }
  | { kind: "found"; found: WrittenTo; wrong: string | null }
  | { kind: "adding" }
  | { kind: "done"; result: PeopleImportResult };

interface Props {
  /** The address books PM is sending changes to. */
  sendsTo: readonly ContactProvider[];
  /** Opens the mailboxes in Settings, where that can be done from here. */
  onLink?: () => void;
  onClose: () => void;
  /** "Review possible duplicates" was pressed. */
  onReview: () => void;
}

export function WrittenToDialog({ sendsTo, onLink, onClose, onReview }: Props) {
  const [step, setStep] = useState<Step>({ kind: "looking" });
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [given, setGiven] = useState<ReadonlyMap<number, Given>>(new Map());
  const gone = useRef(false);

  const look = useCallback(async () => {
    try {
      const found = await peopleWrittenTo();
      if (gone.current) return;
      setTicked(new Set());
      setGiven(new Map());
      setStep({ kind: "found", found, wrong: null });
    } catch (err) {
      if (!gone.current)
        setStep({ kind: "failed", wrong: errorWords(err, say("PM couldn't read the mail.")) });
    }
  }, []);
  useEffect(() => {
    gone.current = false;
    void look();
    return () => {
      gone.current = true;
    };
  }, [look]);

  async function add(found: WrittenTo) {
    const pick = (n: number, onto: number | null): WrittenToPick => {
      const { name, address } = found.people[n];
      return { name, address, onto };
    };
    const picks = [
      ...[...ticked].map((n) => {
        const { known } = found.people[n];
        return pick(n, known.is === "same_name" ? known.who.id : null);
      }),
      ...[...given].map(([n, to]) => pick(n, to === "new" ? null : to.id)),
    ];
    setStep({ kind: "adding" });
    try {
      const result = await addPeopleWrittenTo(picks);
      if (!gone.current) setStep({ kind: "done", result });
    } catch (err) {
      // All of them or none: everything can be tried again.
      if (!gone.current) setStep({ kind: "found", found, wrong: errorWords(err) });
    }
  }

  const count = ticked.size + given.size;
  const cancel = (
    <Button variant="tertiary" onClick={onClose}>
      {say("Cancel")}
    </Button>
  );
  const nobody = step.kind === "found" && step.found.people.length === 0;
  let footer: ReactNode = cancel;
  if (step.kind === "failed")
    footer = (
      <>
        {cancel}
        <Button
          variant="primary"
          onClick={() => {
            setStep({ kind: "looking" });
            void look();
          }}
        >
          {say("Try again")}
        </Button>
      </>
    );
  if (step.kind === "found")
    footer = nobody ? (
      <>
        {!step.found.linked && onLink && (
          <Button
            variant="secondary"
            onClick={() => {
              onClose();
              onLink();
            }}
          >
            {say("Open Settings")}
          </Button>
        )}
        <Button variant="primary" onClick={onClose}>
          {say("Done")}
        </Button>
      </>
    ) : (
      <>
        {cancel}
        <Button variant="primary" disabled={count === 0} onClick={() => void add(step.found)}>
          {count === 0
            ? say("Add to People")
            : say("Add {n} to People", { n: formatNumber(count) })}
        </Button>
      </>
    );
  if (step.kind === "adding") footer = null;
  if (step.kind === "done")
    footer = (
      <>
        {step.result.review > 0 && (
          <Button
            variant="secondary"
            onClick={() => {
              onReview();
              onClose();
            }}
          >
            {say("Review possible duplicates")}
          </Button>
        )}
        <Button variant="primary" onClick={onClose}>
          {say("Done")}
        </Button>
      </>
    );

  return (
    <Dialog
      open
      onClose={() => {
        if (step.kind !== "adding") onClose();
      }}
      title={say("People you write to")}
      helpId="people-import"
      widthClassName="max-w-xl"
      footer={footer}
    >
      <div className="mt-3 space-y-4 text-sm leading-relaxed text-ink2">
        {step.kind === "looking" && (
          <p role="status">{say("Looking through the mail you sent…")}</p>
        )}
        {step.kind === "failed" && <Callout tone="danger">{step.wrong}</Callout>}
        {step.kind === "found" && (
          <>
            {step.wrong !== null && <Callout tone="danger">{step.wrong}</Callout>}
            {nobody ? (
              <p role="status">
                {step.found.linked
                  ? say(
                      "PM found nobody to suggest. Whoever you wrote to in the mail PM has is in People already, or was moved to Trash there.",
                    )
                  : say("PM has no mailbox to look in yet. You can link one in Settings.")}
              </p>
            ) : (
              <Found
                people={step.found.people}
                ticked={ticked}
                onTick={setTicked}
                given={given}
                onGive={(n, to) => {
                  const now = new Map(given);
                  if (to === null) now.delete(n);
                  else now.set(n, to);
                  setGiven(now);
                }}
              />
            )}
            {count > 0 && sendsTo.length > 0 && (
              <p className="text-xs text-ink3">
                {say("If PM keeps a contact in sync, the new address goes to {books} too.", {
                  books: sayList(sendsTo.map(contactsBookName)),
                })}
              </p>
            )}
          </>
        )}
        {step.kind === "adding" && <p role="status">{say("Adding them to People…")}</p>}
        {step.kind === "done" && <Done result={step.result} />}
      </div>
    </Dialog>
  );
}

const rowWords = (row: Row): string => `${row.name} ${row.address}`;
const rowLine = (row: Row) => ({
  title: row.name || row.address,
  about: [
    ...(row.name ? [row.address] : []),
    sayCount(row.mails, "{n} mail from you", "{n} mails from you", { n: formatNumber(row.mails) }),
    say("last on {day}", { day: formatDate(row.last) }),
  ].join(" · "),
});
const sameLine = (row: Row) => {
  const line = rowLine(row);
  return row.known.is === "same_name" && row.known.who.name !== row.name
    ? {
        ...line,
        about: say("{about}, for your contact {name}", {
          about: line.about,
          name: row.known.who.name,
        }),
      }
    : line;
};

function Found({
  people,
  ticked,
  onTick,
  given,
  onGive,
}: {
  people: readonly Row[];
  ticked: ReadonlySet<number>;
  onTick: (ticked: ReadonlySet<number>) => void;
  given: ReadonlyMap<number, Given>;
  onGive: (n: number, to: Given | null) => void;
}) {
  const rows = useMemo(() => {
    const all = numbered(people);
    const of = (is: Row["known"]["is"]) => all.filter(([, row]) => row.known.is === is);
    return { same: of("same_name"), unsure: of("unsure"), fresh: of("new") };
  }, [people]);
  return (
    <>
      <p>
        {say(
          "You sent mail to these people, and they aren't in People. PM looked just now, only in the mail it has on this computer, and keeps no list of them. Only who you tick is saved.",
        )}
      </p>
      <Ticks
        title={say("Same name as a contact: adds the email address to it")}
        rows={rows.same}
        ticked={ticked}
        onTick={onTick}
        words={rowWords}
        line={sameLine}
      />
      <Assign
        title={say("Several have this name: say who it is")}
        rows={rows.unsure}
        given={given}
        onGive={onGive}
        words={rowWords}
        line={rowLine}
        offersNew
      />
      <Ticks
        title={say("Not in your contacts: makes a new contact")}
        rows={rows.fresh}
        ticked={ticked}
        onTick={onTick}
        words={rowWords}
        line={rowLine}
      />
    </>
  );
}

function Done({ result }: { result: PeopleImportResult }) {
  const { added, updated } = result;
  return (
    <div role="status" className="space-y-1">
      {added > 0 && <p>{sayCount(added, "{n} new contact.", "{n} new contacts.")}</p>}
      {updated > 0 && (
        <p>
          {sayCount(
            updated,
            "{n} contact has another address now.",
            "{n} contacts have another address now.",
          )}
        </p>
      )}
      {added + updated === 0 && <p>{say("They were all in People already.")}</p>}
    </div>
  );
}
