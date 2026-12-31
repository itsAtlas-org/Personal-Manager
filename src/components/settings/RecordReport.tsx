// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A report from PM's own record. The person reads the whole text here before it goes anywhere, and what is
// saved or copied is that text.

import { useEffect, useState } from "react";
import { ownRecordReport, saveOwnRecordReport } from "../../lib/ipc";
import { Button, Callout, Dialog, SegmentedControl } from "../ui";

const DAYS = [
  { value: "1", label: "1 day" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
] as const;
type Days = (typeof DAYS)[number]["value"];

export function RecordReport({
  hasActions,
  onClose,
}: {
  /** Whether anything the person did is recorded, so that there is something to leave out. */
  hasActions: boolean;
  onClose: () => void;
}) {
  const [days, setDays] = useState<Days>("7");
  const [full, setFull] = useState(false);
  const [actions, setActions] = useState(hasActions);
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    setText(null);
    setNote(null);
    setError(null);
    ownRecordReport(Number(days), full, actions)
      .then((t) => !gone && setText(t))
      .catch((e) => !gone && setError(String(e)));
    return () => {
      gone = true;
    };
  }, [days, full, actions]);

  async function save() {
    setNote(null);
    setError(null);
    try {
      if (await saveOwnRecordReport()) setNote("Saved.");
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
      setNote("Copied.");
    } catch {
      setError("PM couldn't copy it. Save it as a file instead.");
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="A report on PM"
      subtitle="Read it first. It goes nowhere until you save or copy it."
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
            Close
          </Button>
          <Button variant="secondary" disabled={text === null} onClick={() => void copy()}>
            Copy
          </Button>
          <Button variant="primary" disabled={text === null} onClick={() => void save()}>
            Save&hellip;
          </Button>
        </>
      }
    >
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <SegmentedControl
          ariaLabel="How far back"
          options={DAYS}
          value={days}
          onChange={(v: Days) => setDays(v)}
        />
        <label className="flex items-center gap-2 text-sm text-ink2">
          <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
          With the text of errors
        </label>
        {hasActions && (
          <label className="flex items-center gap-2 text-sm text-ink2">
            <input
              type="checkbox"
              checked={actions}
              onChange={(e) => setActions(e.target.checked)}
            />
            With what you did
          </label>
        )}
      </div>
      <p className="mt-2 text-xs text-ink3">
        {full
          ? "That text can name your files, projects and accounts. Look through it before you share it."
          : "Without that text, the report holds only times, counts and names from PM\u2019s code."}
      </p>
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
