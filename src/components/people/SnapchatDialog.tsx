// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Import…'s "From a Snapchat export…": what the export holds, and what of it PM may keep. Nothing is written
// before the last button.
//
// It is other people's data as much as the person's, so each part says what it is and what becomes of it, and
// the person ticks: friends one by one, and saved chats, of which none is ticked for them. A friend who has a
// contact's name is asked about, never matched by itself; only a full name ("Ada Example", not "Ada") is ticked
// at first. The places are the Travel mod's to read, so here they are only mentioned.
//
// PM keeps the export in memory while this is open and forgets it when it closes.

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { formatDateOnly, formatNumber } from "../../lib/format";
import {
  addSnapchatChat,
  addSnapchatFriends,
  discardSnapchatExport,
  pickSnapchatExport,
} from "../../lib/ipc";
import { contactsBookName, type ContactProvider } from "../../lib/contactsProvider";
import { errorWords, foldName } from "../../lib/people";
import type { PeopleImportResult, SnapchatPreview } from "../../lib/types";
import { keepUnmarked, useTickRun } from "../../kit/lib/useTickRun";
import { say, sayCount, sayList, sayWith } from "../../kit/lib/words";
import { Button, Callout, Dialog, Input } from "../ui";
import { Progress } from "../ui/Progress";

/** From how many on a list can be searched. */
const SEARCH_FROM = 10;
/** How many are drawn at first, and with each press for more. */
const PAGE = 50;
/** A long list scrolls by itself, so that the chats under the friends and the buttons stay in sight. */
const TALLEST = "max-h-60 overflow-y-auto pr-2";

type Friend = SnapchatPreview["friends"][number];
type Chat = SnapchatPreview["chats"][number];

interface Outcome {
  friends: PeopleImportResult | null;
  added: number;
  continued: number;
  /** Chats that were ticked and didn't get in: stopped, or after a failure. */
  left: number;
  wrong: string | null;
}

type Step =
  | { kind: "choosing"; wrong: string | null }
  | { kind: "reading" }
  | { kind: "found"; preview: SnapchatPreview; wrong: string | null }
  | { kind: "adding"; done: number; all: number }
  | { kind: "done"; outcome: Outcome };

const isFullName = (name: string): boolean => foldName(name).includes(" ");
const numbered = <T,>(rows: readonly T[]): [number, T][] => rows.map((row, n) => [n, row]);

interface Props {
  /** The address books PM is sending changes to. */
  sendsTo: readonly ContactProvider[];
  onClose: () => void;
  /** "Review possible duplicates" was pressed. */
  onReview: () => void;
}

export function SnapchatDialog({ sendsTo, onClose, onReview }: Props) {
  const [step, setStep] = useState<Step>({ kind: "choosing", wrong: null });
  const [friends, setFriends] = useState<ReadonlySet<number>>(new Set());
  const [chats, setChats] = useState<ReadonlySet<number>>(new Set());
  const [label, setLabel] = useState(false);
  const held = useRef<string | null>(null);
  const gone = useRef(false);
  const stop = useRef(false);
  const busy = useRef(false);
  const [stopping, setStopping] = useState(false);

  function forget() {
    const id = held.current;
    held.current = null;
    if (id !== null) discardSnapchatExport(id).catch(() => {});
  }
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      stop.current = true;
      // While chats come in, the loop lets go of it at its end.
      if (!busy.current) forget();
    };
  }, []);

  async function choose() {
    setStep({ kind: "reading" });
    try {
      const preview = await pickSnapchatExport();
      if (gone.current) {
        if (preview) discardSnapchatExport(preview.preview_id).catch(() => {});
        return;
      }
      if (preview === null) {
        setStep({ kind: "choosing", wrong: null });
        return;
      }
      held.current = preview.preview_id;
      setFriends(
        new Set(
          numbered(preview.friends)
            .filter(([, f]) => f.known.is === "same_name" && isFullName(f.name))
            .map(([n]) => n),
        ),
      );
      setChats(new Set());
      setStep({ kind: "found", preview, wrong: null });
    } catch (err) {
      if (!gone.current)
        setStep({ kind: "choosing", wrong: errorWords(err, say("PM couldn't read that file.")) });
    }
  }

  async function add(preview: SnapchatPreview) {
    const id = preview.preview_id;
    const [people, wanted] = [[...friends], [...chats]];
    busy.current = true;
    stop.current = false;
    setStopping(false);
    const outcome: Outcome = { friends: null, added: 0, continued: 0, left: 0, wrong: null };
    setStep({ kind: "adding", done: 0, all: wanted.length });
    try {
      if (people.length > 0) {
        const picks = people.map((n) => {
          const known = preview.friends[n].known;
          return { n, onto: known.is === "same_name" ? known.who.id : null };
        });
        outcome.friends = await addSnapchatFriends(id, picks, { label: label ? "Snapchat" : null });
      }
    } catch (err) {
      busy.current = false;
      if (gone.current) forget();
      // Nothing is in PM yet, so everything can be tried again.
      else setStep({ kind: "found", preview, wrong: errorWords(err) });
      return;
    }
    for (const [at, n] of wanted.entries()) {
      if (stop.current) {
        outcome.left = wanted.length - at;
        break;
      }
      try {
        const done = await addSnapchatChat(id, n);
        if (done === "added") outcome.added += 1;
        if (done === "continued") outcome.continued += 1;
      } catch (err) {
        // What stopped this one (no engine, no space) stops the next one too.
        outcome.left = wanted.length - at;
        outcome.wrong = errorWords(err);
        break;
      }
      if (!gone.current) setStep({ kind: "adding", done: at + 1, all: wanted.length });
    }
    busy.current = false;
    forget();
    if (!gone.current) setStep({ kind: "done", outcome });
  }

  const count = friends.size + chats.size;
  const close = (
    <Button variant="tertiary" onClick={onClose}>
      {say("Cancel")}
    </Button>
  );
  let footer: ReactNode = close;
  if (step.kind === "choosing")
    footer = (
      <>
        {close}
        <Button variant="primary" onClick={() => void choose()}>
          {say("Choose the files")}
        </Button>
      </>
    );
  if (step.kind === "found")
    footer = (
      <>
        {close}
        <Button variant="primary" disabled={count === 0} onClick={() => void add(step.preview)}>
          {count === 0 ? say("Bring in") : say("Bring in {n}", { n: formatNumber(count) })}
        </Button>
      </>
    );
  if (step.kind === "adding")
    footer = step.all > 0 && (
      <Button
        variant="tertiary"
        disabled={stopping}
        onClick={() => {
          stop.current = true;
          setStopping(true);
        }}
      >
        {stopping ? say("Stopping after this chat…") : say("Stop after this chat")}
      </Button>
    );
  if (step.kind === "done")
    footer = (
      <>
        {(step.outcome.friends?.review ?? 0) > 0 && (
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
      title={step.kind === "done" ? say("Import finished") : say("Bring in from Snapchat")}
      helpId="people-import"
      widthClassName="max-w-xl"
      footer={footer}
    >
      <div className="mt-3 space-y-4 text-sm leading-relaxed text-ink2">
        {step.kind === "choosing" && (
          <>
            {step.wrong !== null && <Callout tone="danger">{step.wrong}</Callout>}
            <HowTo />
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
            <Friends
              preview={step.preview}
              ticked={friends}
              onTick={setFriends}
              label={label}
              onLabel={setLabel}
              sendsTo={sendsTo}
            />
            <Chats rows={step.preview.chats} ticked={chats} onTick={setChats} />
            <Places count={step.preview.places} />
          </>
        )}
        {step.kind === "adding" && (
          <>
            <p role="status">
              {step.all === 0
                ? say("Bringing in your friends…")
                : say("Bringing in chats: {done} of {all}. A long one can take a few minutes.", {
                    done: formatNumber(step.done),
                    all: formatNumber(step.all),
                  })}
            </p>
            <Progress
              value={step.all === 0 ? null : step.done / step.all}
              label={say("Bringing in from Snapchat")}
            />
          </>
        )}
        {step.kind === "done" && <Done outcome={step.outcome} />}
      </div>
    </Dialog>
  );
}

function HowTo() {
  return (
    <>
      <p>
        {say(
          "PM reads the export on this computer and sends it nowhere. You see what is in it first, and only what you tick is kept.",
        )}
      </p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>{say("Sign in at accounts.snapchat.com and open My Data.")}</li>
        <li>
          {sayWith(
            "Switch on <b>Export JSON Files</b>, or PM has nothing to read. Then choose the friends, the chats and the locations.",
            { b: (c) => <strong className="font-semibold text-ink">{c}</strong> },
          )}
        </li>
        <li>
          {say(
            "Download the zip files from Snapchat's mail and choose them here. They can stay zipped.",
          )}
        </li>
      </ol>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="text-sm font-semibold text-ink">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Ticks for the rows, with a search over long lists. Shift and a click ticks everything between two. */
function Ticks<T>({
  title,
  rows,
  ticked,
  onTick,
  words,
  line,
}: {
  title: string;
  rows: readonly [number, T][];
  ticked: ReadonlySet<number>;
  onTick: (ticked: ReadonlySet<number>) => void;
  /** What a search looks in. */
  words: (row: T) => string;
  line: (row: T) => { title: string; about: string; off?: boolean };
}) {
  const [search, setSearch] = useState("");
  const [most, setMost] = useState(PAGE);
  const found = useMemo(() => {
    const wanted = foldName(search);
    return rows.filter(([, row]) => foldName(words(row)).includes(wanted));
  }, [rows, search, words]);
  const drawn = found.slice(0, most);
  const put = (keys: readonly number[], on: boolean) => {
    const now = new Set(ticked);
    for (const n of keys) {
      if (on) now.add(n);
      else now.delete(n);
    }
    onTick(now);
  };
  const free = (some: readonly [number, T][]) =>
    some.filter(([, row]) => line(row).off !== true).map(([n]) => n);
  const { tick } = useTickRun(free(drawn), put);
  const all = free(found);
  const on = all.length > 0 && all.every((n) => ticked.has(n));
  if (rows.length === 0) return null;
  return (
    <div role="group" aria-label={title}>
      <div className="flex items-baseline justify-between gap-3">
        <h4 className="text-xs font-medium text-ink2">
          {title} ({formatNumber(rows.length)})
        </h4>
        {all.length > 1 && (
          <Button variant="tertiary" size="sm" onClick={() => put(all, !on)}>
            {on ? say("Untick all") : say("Tick all")}
          </Button>
        )}
      </div>
      {rows.length >= SEARCH_FROM && (
        <Input
          type="search"
          aria-label={say("Search by name")}
          placeholder={say("Search by name")}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setMost(PAGE);
          }}
          className="mt-1 w-full px-3 py-1.5 text-sm"
        />
      )}
      {drawn.length === 0 && (
        <p role="status" className="mt-2 text-ink3">
          {say("None of them has those words.")}
        </p>
      )}
      <ul className={`mt-1 divide-y divide-border ${drawn.length > 6 ? TALLEST : ""}`}>
        {drawn.map(([n, row]) => {
          const { title: name, about, off } = line(row);
          return (
            <li key={n}>
              <label
                onMouseDown={keepUnmarked}
                className={`flex items-start gap-3 py-1.5 ${off ? "" : "cursor-pointer"}`}
              >
                <input
                  type="checkbox"
                  className="mt-1 accent-[var(--accent)]"
                  checked={ticked.has(n)}
                  disabled={off}
                  onChange={(e) => tick(e, n, e.target.checked)}
                />
                <span className="min-w-0">
                  <span className="block break-words text-ink">{name}</span>
                  <span className="block break-words text-xs text-ink3">{about}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {found.length > most && (
        <Button variant="tertiary" size="sm" onClick={() => setMost(most + PAGE)}>
          {say("Show more")}
        </Button>
      )}
    </div>
  );
}

const friendWords = (f: Friend): string => `${f.name} ${f.username}`;
const chatWords = (c: Chat): string => c.name;

const friendLine = (f: Friend) => ({ title: f.name, about: f.username });
const sameLine = (f: Friend) => ({
  title: f.name,
  about:
    f.known.is === "same_name" && f.known.who.name !== f.name
      ? say("{username}, for your contact {name}", { username: f.username, name: f.known.who.name })
      : f.username,
});

function Friends({
  preview,
  ticked,
  onTick,
  label,
  onLabel,
  sendsTo,
}: {
  preview: SnapchatPreview;
  ticked: ReadonlySet<number>;
  onTick: (ticked: ReadonlySet<number>) => void;
  label: boolean;
  onLabel: (on: boolean) => void;
  sendsTo: readonly ContactProvider[];
}) {
  const rows = useMemo(() => numbered(preview.friends), [preview]);
  const of = (is: Friend["known"]["is"]) => rows.filter(([, f]) => f.known.is === is);
  const [same, fresh, already] = [of("same_name"), of("new"), of("already")];
  const notes = [
    ...(already.length > 0
      ? [
          sayCount(
            already.length,
            "{n} friend is in PM with their Snapchat name already.",
            "{n} friends are in PM with their Snapchat names already.",
          ),
        ]
      : []),
    ...(preview.others > 0
      ? [
          sayCount(
            preview.others,
            "{n} deleted or blocked person or open request is left out.",
            "{n} deleted and blocked people and open requests are left out.",
          ),
        ]
      : []),
  ];
  return (
    <Section title={say("Friends")}>
      {rows.length === 0 ? (
        <p>{say("There are no friends in this export.")}</p>
      ) : (
        <p>
          {say(
            "Snapchat gives a name and a username, and no phone number or email. The friends you tick go into People.",
          )}
        </p>
      )}
      {notes.length > 0 && <p className="text-xs text-ink3">{notes.join(" ")}</p>}
      <Ticks
        title={say("Same name as a contact: adds their Snapchat name to it")}
        rows={same}
        ticked={ticked}
        onTick={onTick}
        words={friendWords}
        line={sameLine}
      />
      {same.length > 0 && sendsTo.length > 0 && (
        <p className="text-xs text-ink3">
          {say("If PM keeps that contact in sync, the Snapchat name goes to {books} too.", {
            books: sayList(sendsTo.map(contactsBookName)),
          })}
        </p>
      )}
      <Ticks
        title={say("Not in your contacts: makes a new contact")}
        rows={fresh}
        ticked={ticked}
        onTick={onTick}
        words={friendWords}
        line={friendLine}
      />
      {same.length + fresh.length > 0 && (
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            className="accent-[var(--accent)]"
            checked={label}
            onChange={(e) => onLabel(e.target.checked)}
          />
          {say("Give everyone ticked the label Snapchat")}
        </label>
      )}
    </Section>
  );
}

function chatLine(chat: Chat) {
  const size = sayCount(chat.messages, "{n} message", "{n} messages");
  const days =
    chat.first === chat.last
      ? formatDateOnly(chat.first)
      : say("{from} to {to}", { from: formatDateOnly(chat.first), to: formatDateOnly(chat.last) });
  const state =
    chat.fresh === 0
      ? [say("in PM already")]
      : chat.fresh < chat.messages
        ? [sayCount(chat.fresh, "{n} new since last time", "{n} new since last time")]
        : [];
  return { title: chat.name, about: [size, days, ...state].join(" · "), off: chat.fresh === 0 };
}

function Chats({
  rows,
  ticked,
  onTick,
}: {
  rows: readonly Chat[];
  ticked: ReadonlySet<number>;
  onTick: (ticked: ReadonlySet<number>) => void;
}) {
  const all = useMemo(() => numbered(rows), [rows]);
  return (
    <Section title={say("Saved chats")}>
      {rows.length === 0 ? (
        <p>{say("There are no saved messages in this export.")}</p>
      ) : (
        <p>
          {say(
            "Snapchat gives only messages that somebody saved. A chat you tick becomes a document, with what the others wrote too. PM's AI can read it like your other documents, and so can an online model if you use one. Pictures stay out.",
          )}
        </p>
      )}
      <Ticks
        title={say("Chats")}
        rows={all}
        ticked={ticked}
        onTick={onTick}
        words={chatWords}
        line={chatLine}
      />
    </Section>
  );
}

function Places({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <Section title={say("Places")}>
      <p>
        {sayCount(
          count,
          "{n} entry says where you were. It stays out here: trips and places are the Travel mod's part.",
          "{n} entries say where you were. They stay out here: trips and places are the Travel mod's part.",
          { n: formatNumber(count) },
        )}
      </p>
    </Section>
  );
}

function Done({ outcome }: { outcome: Outcome }) {
  const { friends, added, continued, left, wrong } = outcome;
  const lines = [
    ...(friends && friends.added > 0
      ? [sayCount(friends.added, "{n} new contact.", "{n} new contacts.")]
      : []),
    ...(friends && friends.updated > 0
      ? [
          sayCount(
            friends.updated,
            "{n} contact has their Snapchat name now.",
            "{n} contacts have their Snapchat names now.",
          ),
        ]
      : []),
    ...(added > 0
      ? [
          sayCount(
            added,
            "{n} chat is in Documents, under To review.",
            "{n} chats are in Documents, under To review.",
          ),
        ]
      : []),
    ...(continued > 0
      ? [sayCount(continued, "{n} chat got its new messages.", "{n} chats got their new messages.")]
      : []),
    ...(left > 0
      ? [
          sayCount(
            left,
            "{n} chat isn't in PM. Choose the export again to carry on.",
            "{n} chats aren't in PM. Choose the export again to carry on.",
          ),
        ]
      : []),
  ];
  return (
    <>
      {wrong !== null && <Callout tone="danger">{wrong}</Callout>}
      <div role="status" className="space-y-1">
        {lines.length === 0 ? (
          <p>{say("There was nothing new to bring in.")}</p>
        ) : (
          lines.map((text) => <p key={text}>{text}</p>)
        )}
      </div>
    </>
  );
}
