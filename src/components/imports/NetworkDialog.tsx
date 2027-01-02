// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Import…'s "From a LinkedIn export…" and "From an Instagram export…": who is in the file, and who of them PM may
// keep. Nothing is written before the last button, and nobody is ticked at first.
//
// LinkedIn says names, so PM can show who seems to be a contact already, for a yes. Instagram says only
// usernames, so there the person says who somebody is, and nobody new is made of it.
//
// PM keeps the export in memory while this is open and forgets it when it closes.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { formatNumber } from "../../lib/format";
import { addNetworkPeople, discardNetworkExport, pickNetworkExport } from "../../lib/ipc";
import { contactsBookName, type ContactProvider } from "../../lib/contactsProvider";
import { errorWords } from "../../lib/people";
import type {
  ExportPick,
  NetworkPreview,
  PeopleImportResult,
  PeopleNetwork,
} from "../../lib/types";
import { NETWORK_NAMES } from "../../lib/social";
import { say, sayCount, sayList } from "../../kit/lib/words";
import { Assign, Section, Ticks, numbered, type Given } from "./Ticks";
import { Button, Callout, Dialog } from "../ui";

type Row = NetworkPreview["people"][number];

type Step =
  | { kind: "choosing"; wrong: string | null }
  | { kind: "reading" }
  | { kind: "found"; preview: NetworkPreview; wrong: string | null }
  | { kind: "adding" }
  | { kind: "done"; result: PeopleImportResult };

interface Props {
  network: PeopleNetwork;
  /** The address books PM is sending changes to. */
  sendsTo: readonly ContactProvider[];
  onClose: () => void;
  /** "Review possible duplicates" was pressed. */
  onReview: () => void;
}

export function NetworkDialog({ network, sendsTo, onClose, onReview }: Props) {
  const [step, setStep] = useState<Step>({ kind: "choosing", wrong: null });
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [given, setGiven] = useState<ReadonlyMap<number, Given>>(new Map());
  const [label, setLabel] = useState(false);
  const held = useRef<string | null>(null);
  const gone = useRef(false);
  const name = NETWORK_NAMES[network];

  function forget() {
    const id = held.current;
    held.current = null;
    if (id !== null) discardNetworkExport(id).catch(() => {});
  }
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      forget();
    };
  }, []);

  async function choose() {
    setStep({ kind: "reading" });
    try {
      const preview = await pickNetworkExport(network);
      if (gone.current) {
        if (preview) discardNetworkExport(preview.preview_id).catch(() => {});
        return;
      }
      if (preview === null) {
        setStep({ kind: "choosing", wrong: null });
        return;
      }
      held.current = preview.preview_id;
      setTicked(new Set());
      setGiven(new Map());
      setStep({ kind: "found", preview, wrong: null });
    } catch (err) {
      if (!gone.current)
        setStep({ kind: "choosing", wrong: errorWords(err, say("PM couldn't read that file.")) });
    }
  }

  async function add(preview: NetworkPreview) {
    const picks: ExportPick[] = [
      ...[...ticked].map((n) => {
        const { known } = preview.people[n];
        return { n, onto: known.is === "same_name" ? known.who.id : null };
      }),
      ...[...given].map(([n, to]) => ({ n, onto: to === "new" ? null : to.id })),
    ];
    setStep({ kind: "adding" });
    try {
      const result = await addNetworkPeople(preview.preview_id, picks, {
        label: label ? name : null,
      });
      forget();
      if (!gone.current) setStep({ kind: "done", result });
    } catch (err) {
      // All of them or none: everything can be tried again.
      if (!gone.current) setStep({ kind: "found", preview, wrong: errorWords(err) });
    }
  }

  const count = ticked.size + given.size;
  const cancel = (
    <Button variant="tertiary" onClick={onClose}>
      {say("Cancel")}
    </Button>
  );
  let footer: ReactNode = cancel;
  if (step.kind === "choosing")
    footer = (
      <>
        {cancel}
        <Button variant="primary" onClick={() => void choose()}>
          {say("Choose the files")}
        </Button>
      </>
    );
  if (step.kind === "found")
    footer = (
      <>
        {cancel}
        <Button variant="primary" disabled={count === 0} onClick={() => void add(step.preview)}>
          {count === 0 ? say("Bring in") : say("Bring in {n}", { n: formatNumber(count) })}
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
      title={
        step.kind === "done"
          ? say("Import finished")
          : say("Bring in from {network}", { network: name })
      }
      helpId="people-import"
      widthClassName="max-w-xl"
      footer={footer}
    >
      <div className="mt-3 space-y-4 text-sm leading-relaxed text-ink2">
        {step.kind === "choosing" && (
          <>
            {step.wrong !== null && <Callout tone="danger">{step.wrong}</Callout>}
            <HowTo network={network} />
          </>
        )}
        {step.kind === "reading" && (
          <p role="status">
            {say("Choose the files in the window that opened. Then PM reads them…")}
          </p>
        )}
        {step.kind === "found" && (
          <>
            {step.wrong !== null && <Callout tone="danger">{step.wrong}</Callout>}
            <Found
              network={network}
              preview={step.preview}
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
            {count > 0 && sendsTo.length > 0 && (
              <p className="text-xs text-ink3">
                {say("If PM keeps a contact in sync, what comes in here goes to {books} too.", {
                  books: sayList(sendsTo.map(contactsBookName)),
                })}
              </p>
            )}
            {step.preview.people.some((p) => p.known.is !== "already") && (
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="accent-[var(--accent)]"
                  checked={label}
                  onChange={(e) => setLabel(e.target.checked)}
                />
                {say("Give everyone you choose the label {network}", { network: name })}
              </label>
            )}
          </>
        )}
        {step.kind === "adding" && <p role="status">{say("Bringing them in…")}</p>}
        {step.kind === "done" && <Done result={step.result} />}
      </div>
    </Dialog>
  );
}

function HowTo({ network }: { network: PeopleNetwork }) {
  const steps =
    network === "linkedin"
      ? [
          say(
            "On LinkedIn, open Settings & Privacy, then Data privacy, then Get a copy of your data.",
          ),
          say(
            "Choose Connections and ask for the archive. LinkedIn sends a mail when it is ready.",
          ),
          say("Download the file and choose it here. It can stay zipped."),
        ]
      : [
          say(
            "On Instagram, open Accounts Center, then Your information and permissions, then Export your information.",
          ),
          say("Choose Followers and following, for all time. JSON and HTML both work."),
          say("Download the file and choose it here. It can stay zipped."),
        ];
  return (
    <>
      <p>
        {say(
          "PM reads the export on this computer and sends it nowhere. You see who is in it first, and only who you choose is kept.",
        )}
      </p>
      <ol className="list-decimal space-y-1 pl-5">
        {steps.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ol>
    </>
  );
}

const FOLLOWS = {
  each_other: say("You follow each other"),
  you: say("Follows you"),
  by_you: say("You follow them"),
};

const rowWords = (row: Row): string => `${row.name} ${row.username} ${row.about}`;
const rowLine = (row: Row) => ({
  title: row.name,
  about: [row.about || (row.follows ? "" : row.username), row.follows ? FOLLOWS[row.follows] : ""]
    .filter((part) => part !== "")
    .join(" · "),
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
  network,
  preview,
  ticked,
  onTick,
  given,
  onGive,
}: {
  network: PeopleNetwork;
  preview: NetworkPreview;
  ticked: ReadonlySet<number>;
  onTick: (ticked: ReadonlySet<number>) => void;
  given: ReadonlyMap<number, Given>;
  onGive: (n: number, to: Given | null) => void;
}) {
  const rows = useMemo(() => {
    const all = numbered(preview.people);
    const of = (is: Row["known"]["is"]) => all.filter(([, row]) => row.known.is === is);
    return {
      same: of("same_name"),
      unsure: of("unsure"),
      fresh: of("new"),
      already: of("already"),
    };
  }, [preview]);
  const linkedin = network === "linkedin";
  const notes = [
    ...(rows.already.length > 0
      ? [
          sayCount(
            rows.already.length,
            "{n} person is in PM with this link already.",
            "{n} people are in PM with this link already.",
            { n: formatNumber(rows.already.length) },
          ),
        ]
      : []),
    ...(preview.unread > 0
      ? [
          sayCount(
            preview.unread,
            "{n} line has no name or no link and is left out.",
            "{n} lines have no name or no link and are left out.",
            { n: formatNumber(preview.unread) },
          ),
        ]
      : []),
    ...(preview.own
      ? [
          say(
            "Your own jobs and schools are in the file too. They stay out: they are nobody else's.",
          ),
        ]
      : []),
  ];
  return (
    <Section title={linkedin ? say("Connections") : say("Followers and following")}>
      {preview.people.length === 0 ? (
        <p>{say("There is nobody in this export.")}</p>
      ) : (
        <p>
          {linkedin
            ? say(
                "LinkedIn gives a name and a link, and sometimes an email, a company and a job title. Who you choose goes into People.",
              )
            : say(
                "Instagram gives usernames and no names, so PM can't tell who they are. Say it for the ones you want, and their link goes to that contact.",
              )}
        </p>
      )}
      {notes.length > 0 && <p className="text-xs text-ink3">{notes.join(" ")}</p>}
      <Ticks
        title={say("Same name as a contact: adds the link to it, and what it lacks")}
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
      {linkedin ? (
        <Ticks
          title={say("Not in your contacts: makes a new contact")}
          rows={rows.fresh}
          ticked={ticked}
          onTick={onTick}
          words={rowWords}
          line={rowLine}
        />
      ) : (
        <Assign
          title={say("Accounts")}
          rows={rows.fresh}
          given={given}
          onGive={onGive}
          words={rowWords}
          line={rowLine}
          offersNew={false}
        />
      )}
    </Section>
  );
}

function Done({ result }: { result: PeopleImportResult }) {
  const { added, updated } = result;
  return (
    <div role="status" className="space-y-1">
      {added > 0 && <p>{sayCount(added, "{n} new contact.", "{n} new contacts.")}</p>}
      {updated > 0 && (
        <p>{sayCount(updated, "{n} contact has more now.", "{n} contacts have more now.")}</p>
      )}
      {added + updated === 0 && <p>{say("There was nothing new to bring in.")}</p>}
    </div>
  );
}
