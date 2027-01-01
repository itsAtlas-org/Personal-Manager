// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A report from PM's own record. The person reads the whole text here before it goes anywhere, and what is
// saved or copied is that text. There are two (Atlas, 31-12-2026): one with nothing private in it, for anybody to
// send, and one for themselves, with whatever they tick. It opens on the first.

import { useEffect, useState } from "react";
import { ownRecordReport, saveOwnRecordReport } from "../../lib/ipc";
import { Button, Callout, Dialog, SegmentedControl } from "../ui";
import { say, sayCount } from "../../kit/lib/words";

const DAYS = [
  { value: "1", label: sayCount(1, "{n} day", "{n} days") },
  { value: "7", label: sayCount(7, "{n} day", "{n} days") },
  { value: "30", label: sayCount(30, "{n} day", "{n} days") },
  { value: "90", label: sayCount(90, "{n} day", "{n} days") },
] as const;
type Days = (typeof DAYS)[number]["value"];

const WHICH = [
  { value: "send", label: say("To send") },
  { value: "own", label: say("For myself") },
] as const;
type Which = (typeof WHICH)[number]["value"];

export function RecordReport({
  hasActions,
  hasAsked,
  onClose,
}: {
  /** Whether anything the person did is recorded, so that there is something to leave out. */
  hasActions: boolean;
  /** Whether the assistant's log holds anything. */
  hasAsked: boolean;
  onClose: () => void;
}) {
  const [days, setDays] = useState<Days>("7");
  const [which, setWhich] = useState<Which>("send");
  const [full, setFull] = useState(true);
  const [actions, setActions] = useState(hasActions);
  const [asked, setAsked] = useState(false);
  const own = which === "own";
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    setText(null);
    setNote(null);
    setError(null);
    ownRecordReport(Number(days), own && full, own && actions, own && asked)
      .then((t) => !gone && setText(t))
      .catch((e) => !gone && setError(String(e)));
    return () => {
      gone = true;
    };
  }, [days, own, full, actions, asked]);

  async function save() {
    setNote(null);
    setError(null);
    try {
      if (await saveOwnRecordReport()) setNote(say("Saved."));
    } catch (e) {
      setError(String(e));
    }
  }

  async function copy() {
    setNote(null);
    setError(null);
    try {
      if (!navigator.clipboard || text === null) throw new Error("no clipboard");
      await navigator.clipboard.writeText(text);
      setNote(say("Copied."));
    } catch {
      setError(say("PM couldn't copy it. Save it as a file instead."));
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={say("A report on PM")}
      subtitle={say("Read it first. It goes nowhere until you save or copy it.")}
      helpId="settings-record"
      widthClassName="max-w-3xl"
      footer={
        <>
          {note && (
            <span role="status" className="mr-auto self-center text-xs text-ink3">
              {note}
            </span>
          )}
          <Button variant="tertiary" onClick={onClose}>
            {say("Close")}
          </Button>
          <Button variant="secondary" disabled={text === null} onClick={() => void copy()}>
            {say("Copy")}
          </Button>
          <Button variant="primary" disabled={text === null} onClick={() => void save()}>
            {say("Save…")}
          </Button>
        </>
      }
    >
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <SegmentedControl
          ariaLabel={say("Which report")}
          options={WHICH}
          value={which}
          onChange={(v: Which) => setWhich(v)}
        />
        <SegmentedControl
          ariaLabel={say("How far back")}
          options={DAYS}
          value={days}
          onChange={(v: Days) => setDays(v)}
        />
      </div>
      {own && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex items-center gap-2 text-sm text-ink2">
            <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
            {say("With the text of errors")}
          </label>
          {hasActions && (
            <label className="flex items-center gap-2 text-sm text-ink2">
              <input
                type="checkbox"
                checked={actions}
                onChange={(e) => setActions(e.target.checked)}
              />
              {say("With what you did")}
            </label>
          )}
          {hasAsked && (
            <label className="flex items-center gap-2 text-sm text-ink2">
              <input type="checkbox" checked={asked} onChange={(e) => setAsked(e.target.checked)} />
              {say("With what you asked the assistant")}
            </label>
          )}
        </div>
      )}
      <p className="mt-2 text-xs text-ink3">
        {own
          ? say(
              "Not one to send around. It says when you used PM, and the text of errors can name your files, projects and accounts.",
            )
          : say(
              "Nothing private is in it, so anyone can send it to whoever fixes PM. It says which parts of PM went wrong or were slow, how often and on which days, and what system it runs on. No names, words, files or accounts, and no times of day.",
            )}
      </p>
      {own && asked && (
        <p className="mt-2 text-xs text-ink3">
          {say(
            "What you typed to the assistant and what it answered is in it word for word, with any names, mails and events in it.",
          )}
        </p>
      )}
      {error && <Callout className="mt-3">{error}</Callout>}
      <pre
        tabIndex={0}
        aria-label="The report"
        aria-busy={text === null && error === null}
        className="mt-3 h-[45vh] overflow-auto rounded-sm border border-border bg-bg p-3 font-mono text-xs whitespace-pre-wrap text-ink2"
      >
        {text ?? (error ? "" : "Putting it together\u2026")}
      </pre>
    </Dialog>
  );
}
