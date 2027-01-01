// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The record's Timeline section (spec 6.1): "Last met 12-11-2026 (2 weeks ago)" or "Not met yet" at
// the top, "+ Log", how often to keep in touch (#1689), and the entries newest first. The first page comes with the person; "Show
// earlier entries" reads the next. Edit and Delete are the owner's (it holds the dialogs and does
// the writes), so this draws and asks. A person in Trash is read-only, as their other sections are.
//
// A note and an event's title are other people's text (a file, a sync or a guest wrote them): React
// text only, line breaks kept.

import { useEffect, useRef, useState } from "react";
import { useRememberedFold } from "../../lib/foldPrefs";
import { listTimeline } from "../../lib/ipc";
import { errorWords } from "../../lib/people";
import { lastMetLine } from "../../lib/personRecord";
import { dayKey } from "../../lib/calendar-layout";
import { subjectWords } from "../../lib/mail";
import { entryWhen, entryWith, kindNoun, kindWord, withMail } from "../../lib/timeline";
import type { MailWith, Person, TimelineEntry, TimelinePage, TouchEvery } from "../../lib/types";
import { Button, Collapsible } from "../ui";
import { KeepInTouch } from "./KeepInTouch";
import { OwnNote } from "./StoredNotes";
import { usePersonMail } from "./usePersonMail";
import { say } from "../../kit/lib/words";

interface Props {
  person: Person;
  trashed: boolean;
  today: Date;
  /** Moves each time a write that may change an entry beyond the first page has finished. */
  rev: number;
  onLog: () => void;
  onEdit: (entry: TimelineEntry) => void;
  onDelete: (entry: TimelineEntry) => void;
  onKeepInTouch: (every: TouchEvery | null) => void;
  /** Opens a mail in the Mail tab; without it a mail is only a line. */
  onOpenMail?: (id: number) => void;
}

export function PersonTimeline({
  person,
  trashed,
  today,
  rev,
  onLog,
  onEdit,
  onDelete,
  onKeepInTouch,
  onOpenMail,
}: Props) {
  const mail = usePersonMail(person);
  const [open, setOpen] = useRememberedFold("people.record.timeline", true);
  const first: TimelinePage = person.timeline;
  // Later pages, read on request; the record's own page is always the newest, so they follow it.
  const [more, setMore] = useState<TimelineEntry[]>([]);
  const [next, setNext] = useState(first.next);
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Bumped whenever the pages read so far are thrown away: a reply sent before that is stale.
  const generation = useRef(0);

  // The record is read again after every write on it (a star, a label), and none of those touch the
  // timeline: the pages read so far stay. Start over from the first page, which is the truth, only
  // when it really changed (another person, other entries, another next page), or when `rev` moved:
  // the owner bumps it once a log, an edit, a delete or a merge has FINISHED, and any of those may
  // sit on an earlier page the first page doesn't show. (Not when the button is clicked: an
  // unrelated re-read can land between the click and the write and would swallow the signal.)
  const seen = useRef({ id: person.id, page: JSON.stringify(first), rev });
  useEffect(() => {
    const page = JSON.stringify(first);
    const same =
      seen.current.id === person.id && seen.current.page === page && seen.current.rev === rev;
    seen.current = { id: person.id, page, rev };
    if (same) return;
    generation.current++;
    setMore([]);
    setNext(first.next);
    setFailed(null);
  }, [first, person.id, rev]);

  async function showMore() {
    if (!next || reading) return;
    setReading(true);
    setFailed(null);
    const sentFor = generation.current;
    try {
      const page = await listTimeline(person.id, next);
      // The timeline was started over while this was out: the new first page is the truth.
      if (generation.current !== sentFor) return;
      setMore((prev) => [...prev, ...page.entries]);
      setNext(page.next);
    } catch (err) {
      if (generation.current === sentFor) {
        setFailed(errorWords(err, say("PM couldn't read earlier entries just now.")));
      }
    } finally {
      setReading(false);
    }
  }

  /** The switch for mail on everybody's page, or an earlier page of it. */
  async function ofMail(ask: () => Promise<void>) {
    setReading(true);
    setFailed(null);
    try {
      await ask();
    } catch (err) {
      setFailed(errorWords(err, say("PM couldn't read the mail just now.")));
    } finally {
      setReading(false);
    }
  }

  const entries = [...first.entries, ...more];
  const items = withMail(entries, mail.entries);
  // You don't meet yourself: no "last met" on your own record, and no Timeline at all until something
  // is in it (an entry made before you said this is you stays listed).
  const you = person.is_me === true;
  if (you && entries.length === 0 && !next) return null;
  const lastMet = <p className="text-sm text-ink2">{lastMetLine(person.last_met, today)}</p>;
  return (
    <section aria-label={say("Timeline")} data-help="people-timeline">
      <Collapsible
        title={say("Timeline")}
        open={open}
        onOpenChange={setOpen}
        meta={items.length || undefined}
      >
        <div className="mt-2 flex flex-col gap-3 pl-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {open && (you ? <span /> : lastMet)}
            {!trashed && (
              <div className="flex flex-wrap items-center gap-1">
                {mail.offered && (
                  <Button
                    variant="tertiary"
                    size="xs"
                    disabled={reading}
                    title={say("The mail you had with people, on everybody's page")}
                    onClick={() => void ofMail(() => mail.show(!mail.shown))}
                  >
                    {mail.shown ? say("Hide mail") : say("Show mail")}
                  </Button>
                )}
                <Button variant="secondary" size="xs" onClick={onLog}>
                  {say("+ Log")}
                </Button>
              </div>
            )}
          </div>
          {!you && !trashed && (
            <KeepInTouch touch={person.in_touch ?? null} today={today} onChoose={onKeepInTouch} />
          )}

          {items.length === 0 ? (
            <p className="text-sm text-ink3">
              {!trashed
                ? say("Nothing logged yet. Log a meeting, a call or a message to remember it.")
                : say("Nothing logged yet.")}
            </p>
          ) : (
            <ul
              aria-label={say("Timeline entries")}
              className="m-0 flex list-none flex-col gap-3 p-0"
            >
              {items.map((item) => {
                if ("mail" in item)
                  return (
                    <MailLine key={`mail-${item.mail.id}`} mail={item.mail} onOpen={onOpenMail} />
                  );
                const e = item.entry;
                const when = entryWhen(e);
                const who = entryWith(e);
                return (
                  <li key={e.id} className="flex flex-col gap-0.5 text-sm">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium text-ink">{kindWord(e.kind)}</span>
                      <span className="text-xs text-ink3">{when}</span>
                    </div>
                    {e.event_title && (
                      <p className="break-words text-xs text-ink3">
                        {say("From “{eventTitle}”", { eventTitle: e.event_title })}
                      </p>
                    )}
                    {who !== "" && <p className="break-words text-xs text-ink3">{who}</p>}
                    {e.note.trim() !== "" && (
                      <p className="whitespace-pre-wrap break-words text-ink2">{e.note}</p>
                    )}
                    {!trashed && (
                      <div className="flex items-center gap-1">
                        <Button
                          variant="tertiary"
                          size="xs"
                          aria-label={say("Edit the {kind} on {when}", {
                            kind: kindNoun(e.kind),
                            when,
                          })}
                          onClick={() => onEdit(e)}
                        >
                          {say("Edit")}
                        </Button>
                        <Button
                          variant="tertiary"
                          size="xs"
                          aria-label={say("Delete the {kind} on {when}", {
                            kind: kindNoun(e.kind),
                            when,
                          })}
                          onClick={() => onDelete(e)}
                        >
                          {say("Delete")}
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {entries.length > 0 && <OwnNote />}

          {failed && (
            <p role="alert" className="text-xs text-st-due">
              {failed}
            </p>
          )}
          {(next || mail.more) && (
            <div className="flex flex-wrap gap-1">
              {next && (
                <Button
                  variant="tertiary"
                  size="xs"
                  disabled={reading}
                  onClick={() => void showMore()}
                >
                  {say("Show earlier entries")}
                </Button>
              )}
              {mail.more && (
                <Button
                  variant="tertiary"
                  size="xs"
                  disabled={reading}
                  onClick={() => void ofMail(mail.loadMore)}
                >
                  {say("Show earlier mail")}
                </Button>
              )}
            </div>
          )}
        </div>
      </Collapsible>
      {/* Folded, the section still says when you last met (spec 6.1 puts it at the top). */}
      {!open && !you && <div className="mt-1 pl-5">{lastMet}</div>}
    </section>
  );
}

/** A conversation by mail: the day, who wrote last, what it is about. Its words stay in the Mail tab. */
function MailLine({ mail, onOpen }: { mail: MailWith; onOpen?: (id: number) => void }) {
  const at = new Date(mail.received_at);
  const about = subjectWords(mail.subject);
  return (
    <li className="flex flex-col gap-0.5 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium text-ink">{say("Mail")}</span>
        <span className="text-xs text-ink3">
          {entryWhen({ on_date: dayKey(at), at: mail.received_at })}
        </span>
        <span className="text-xs text-ink3">
          {mail.from_them ? say("from them") : say("to them")}
        </span>
        {mail.mails > 1 && (
          <span className="text-xs text-ink3">{say("{n} mails", { n: mail.mails })}</span>
        )}
      </div>
      {onOpen ? (
        <button
          type="button"
          title={say("Open this mail")}
          onClick={() => onOpen(mail.id)}
          className="self-start break-words text-left text-accent-text underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent-text"
        >
          {about}
        </button>
      ) : (
        <p className="break-words text-ink2">{about}</p>
      )}
    </li>
  );
}
