// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who spoke, above the document of a meeting: "Speaker 1" gets a name here, once for all they said. PM offers
// the people on the calendar event of that time, and fills in a name where something in the meeting tells whose
// it is. Nothing is a name until the user saves it, and nothing about a voice is kept.

import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";

import { announceWritten } from "../../lib/documentWrites";
import { documentEditText, peopleAtMeeting, saveDocumentText } from "../../lib/ipc";
import { clock } from "../../lib/recording";
import {
  YOU,
  cleanName,
  guessNames,
  isNameless,
  isYou,
  quoteOf,
  renameSpeakers,
  speakersIn,
  turnsOf,
  type Guess,
} from "../../lib/speakers";
import type { AtMeeting } from "../../lib/types";
import { Button, Callout, Field, Input } from "../ui";
import { say, sayQuoted, sayCommas, sayList, sayWith } from "../../kit/lib/words";

/** The most people offered for one speaker. */
const OFFERED = 6;

/** The text before the last save, to go back to it. `hash` names the text that save made. */
interface Before {
  text: string;
  hash: string;
}

const failed = (e: unknown) => (e instanceof Error ? e.message : String(e));

function because(guess: Guess, event: string | undefined): string {
  const { why } = guess;
  switch (why.kind) {
    case "said":
      return guess.known
        ? say("They said so at {at}.", { at: clock(why.at) })
        : say("They may have said their name at {at}.", { at: clock(why.at) });
    case "thanked":
      return say("Somebody thanked them by this name at {at}.", { at: clock(why.at) });
    case "called":
      return say("They spoke after this name was called, at {at}.", { at: clock(why.at) });
    case "left":
      return event
        ? say("Nobody else is left on “{event}”.", { event })
        : say("Nobody else is left on the event.");
  }
}

export function SpeakerNames({ docId, body }: { docId: number; body: string | null }) {
  // The reader has no text for a moment after each save.
  const [text, setText] = useState(body);
  if (body !== null && body !== text) setText(body);
  const turns = useMemo(() => turnsOf(text ?? ""), [text]);
  const speakers = useMemo(() => speakersIn(turns), [turns]);
  const [open, setOpen] = useState(false);
  const [before, setBefore] = useState<Before | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Old names that stayed in the summary, for they might be words. */
  const [left, setLeft] = useState<string[]>([]);
  const opener = useRef<HTMLButtonElement>(null);

  const close = () => {
    setOpen(false);
    setError(null);
    opener.current?.focus();
  };

  async function save(names: ReadonlyMap<string, string>) {
    setBusy(true);
    setError(null);
    setLeft([]);
    try {
      // The text as it is now: it may have been edited since the reader took it.
      for (let tries = 0; ; tries += 1) {
        const now = await documentEditText(docId);
        if (now.body === null || now.base_hash === null) throw new Error(now.policy.reason);
        const named = renameSpeakers(now.body, names);
        const done = await saveDocumentText(docId, now.base_hash, named.text);
        if (done.status === "saved") {
          setLeft(named.left);
          setBefore({ text: now.body, hash: done.base_hash });
          announceWritten(done.document);
          return close();
        }
        if (done.because !== "stale") throw new Error(done.message);
        if (tries > 0) throw new Error(say("Something else is changing this document. Try again."));
      }
    } catch (e) {
      setError(failed(e));
    } finally {
      setBusy(false);
    }
  }

  async function undo({ text, hash }: Before) {
    setBusy(true);
    setError(null);
    try {
      const done = await saveDocumentText(docId, hash, text);
      if (done.status === "saved") {
        setBefore(null);
        setLeft([]);
        announceWritten(done.document);
      } else if (done.because === "stale") {
        setBefore(null);
        setError(say("The document was changed since, so PM can't take the names back."));
      } else {
        // It may work in a moment.
        setError(done.message);
      }
    } catch (e) {
      setError(failed(e));
    } finally {
      setBusy(false);
      opener.current?.focus();
    }
  }

  if (speakers.length === 0) return null;
  return (
    <section
      aria-label={say("Who spoke")}
      data-help="meeting-names"
      className="shrink-0 border-b border-rule px-4 py-2"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 truncate text-xs text-ink3" title={sayCommas(speakers)}>
          {sayWith("Speakers: <span>{join}</span>", {
            span: (c) => <span className="text-ink2">{c}</span>,
            join: sayCommas(speakers),
          })}
        </p>
        {before && !open && (
          <Button size="xs" variant="tertiary" disabled={busy} onClick={() => void undo(before)}>
            {busy ? say("Undoing…") : say("Undo")}
          </Button>
        )}
        <Button
          ref={opener}
          size="xs"
          variant="secondary"
          aria-expanded={open}
          // Never disabled, or it couldn't take the focus back when a save is done.
          aria-disabled={busy}
          onClick={() => {
            if (busy) return;
            if (open) close();
            else setOpen(true);
          }}
        >
          {speakers.some(isNameless) ? say("Name them") : say("Change names")}
        </Button>
      </div>
      {open && (
        <Names
          docId={docId}
          turns={turns}
          speakers={speakers}
          busy={busy}
          onSave={(names) => void save(names)}
          onClose={close}
        />
      )}
      {left.length > 0 && !open && (
        <p role="status" className="mt-1 text-xs text-ink3">
          {say(
            "The summary still says {names}: PM can’t tell a name like that from an ordinary word. Use Edit to change it there.",
            { names: sayList(left.map(sayQuoted)) },
          )}
        </p>
      )}
      {error && <Callout className="mt-2">{error}</Callout>}
    </section>
  );
}

interface NamesProps {
  docId: number;
  turns: ReturnType<typeof turnsOf>;
  speakers: string[];
  busy: boolean;
  onSave: (names: ReadonlyMap<string, string>) => void;
  onClose: () => void;
}

function Names({ docId, turns, speakers, busy, onSave, onClose }: NamesProps) {
  /** Undefined until PM has looked in the calendar, null when nothing was in it. */
  const [event, setEvent] = useState<AtMeeting | null>();
  const [unread, setUnread] = useState(false);
  /** What the user has typed. A speaker who isn't here shows what PM guesses. */
  const [typed, setTyped] = useState<Record<string, string>>({});
  const lasted = turns[turns.length - 1]?.at ?? 0;
  useEffect(() => {
    let gone = false;
    peopleAtMeeting(docId, lasted)
      .then((found) => !gone && setEvent(found))
      .catch(() => {
        if (gone) return;
        setUnread(true);
        setEvent(null);
      });
    return () => {
      gone = true;
    };
  }, [docId, lasted]);

  const guesses = useMemo(
    () => (event === undefined ? new Map<string, Guess>() : guessNames(turns, event?.people ?? [])),
    [turns, event],
  );
  const shown = (who: string): string => {
    const guess = guesses.get(who);
    return typed[who] ?? (guess?.known ? guess.name : isYou(who) || isNameless(who) ? "" : who);
  };
  /** An empty field leaves a speaker as they are. */
  const willBe = new Map(speakers.map((who) => [who, cleanName(shown(who)) || who]));
  const all = [...willBe.values()];
  const twice = [...new Set(all.filter((name, i) => all.indexOf(name) !== i))];
  const changed = [...willBe].some(([was, name]) => was !== name);

  const offered = (who: string): string[] => {
    const people = event?.people ?? [];
    if (isYou(who)) return people.filter((p) => p.you).map((p) => p.name);
    const inCall = speakers.some(isYou);
    const guess = guesses.get(who);
    const free = people.filter((p) => !(p.you && inCall) && !all.includes(p.name));
    // Around one microphone the user is one of the voices.
    const user = !inCall && !people.some((p) => p.you) && !all.some(isYou);
    return [
      ...(guess && !guess.known ? [guess.name] : []),
      ...(user ? [YOU] : []),
      ...free.map((p) => p.name),
    ];
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (changed) onSave(willBe);
    else onClose();
  };

  return (
    <form
      className="-mx-1 mt-2 flex max-h-[50vh] flex-col gap-3 overflow-y-auto px-1 pb-1"
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Not the whole reader.
        e.preventDefault();
        onClose();
      }}
    >
      <p className="text-xs text-ink3">
        {event === undefined
          ? say("Looking in your calendar…")
          : event
            ? say(
                "The names PM offers are from “{title}” in your calendar. Check them before you save.",
                { title: event.title },
              )
            : unread
              ? say("PM couldn't look in your calendar, so type the names.")
              : say(
                  "Your calendar has no event with other people at that time, so type the names.",
                )}
      </p>
      {speakers.map((who, i) => {
        const guess = typed[who] === undefined ? guesses.get(who) : undefined;
        const free = shown(who) === "" ? offered(who).slice(0, OFFERED) : [];
        return (
          <div key={who}>
            <Field
              label={who}
              description={
                <>
                  “{quoteOf(turns, who)}”
                  {guess && <span className="block">{because(guess, event?.title)}</span>}
                </>
              }
            >
              {(a11y) => (
                <Input
                  {...a11y}
                  autoFocus={i === 0}
                  value={shown(who)}
                  placeholder={
                    isYou(who) ? say("Your name, if others will read this") : say("Name")
                  }
                  disabled={busy}
                  onChange={(e) => setTyped({ ...typed, [who]: e.target.value })}
                />
              )}
            </Field>
            {free.length > 0 && (
              <div
                className="mt-1 flex flex-wrap gap-1"
                role="group"
                aria-label={say("Names for {who}", { who })}
              >
                {free.map((name) => (
                  <Button
                    key={name}
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => setTyped({ ...typed, [who]: name })}
                  >
                    {name}
                  </Button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {twice.length > 0 && (
        <Callout live={false} role="status">
          {say(
            "{names} is there twice. Saving makes them one speaker, and PM can't tell them apart again later.",
            { names: sayList(twice) },
          )}
        </Callout>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={busy || !changed}>
          {busy ? say("Saving…") : say("Save names")}
        </Button>
        <Button type="button" size="sm" variant="tertiary" disabled={busy} onClick={onClose}>
          {say("Cancel")}
        </Button>
      </div>
    </form>
  );
}
