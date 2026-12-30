// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Developer mode: a trial of telling the assistant what goes on in the user's other AI apps. One of them
// writes a few status lines into a Google document every day, and PM reads that through the connected
// Drive (`assistant/work_log.rs`). Chosen, looked at and stopped here. What the document says is other
// people's text, so it is drawn as plain text.

import { useCallback, useEffect, useState } from "react";
import { formatDate, formatDateTime } from "../../lib/format";
import { chooseWorkLog, readWorkLog, stopWorkLog, workLogState } from "../../lib/ipc";
import type { WorkLog, WorkLogPart } from "../../lib/types";
import { Button, Callout, Explain, Input } from "../ui";
import { DevPanel } from "./DevPanel";

const PARTS: { part: WorkLogPart; label: string }[] = [
  { part: "waiting", label: "Waiting on you" },
  { part: "working", label: "Working now" },
  { part: "other", label: "Other lines" },
  { part: "quiet", label: "Quiet" },
  { part: "finished", label: "Finished" },
  { part: "notes", label: "Notes" },
];

/** The layout PM knows, as another app would be told to write it. */
const LAYOUT = `Work in Claude

2026-12-29 21:45 UTC
Waiting on you
Project: what waits on you
Working now
Project: what is being done
Finished in the last day
Project: what is done`;

export function WorkLogPanel() {
  // Undefined until PM has answered; null while no document is chosen.
  const [log, setLog] = useState<WorkLog | null | undefined>(undefined);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (work: () => Promise<WorkLog | null>) => {
    setBusy(true);
    setError(null);
    try {
      setLog(await work());
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void run(workLogState);
  }, [run]);

  return (
    <DevPanel
      title="Work in other AI apps"
      helpId="dev-work-log"
      subtitle="A Google document that Claude or another AI app keeps up to date, for the assistant to read."
      explain={
        <Explain title="How does this work?">
          <p>
            Have a scheduled task in the other app write a Google document in a Drive you connected
            to PM. While the assistant is on, PM asks about once an hour whether it changed, and
            before it plans your day, and reads it when it did. No AI model is used for that.
          </p>
          <p>
            PM remembers the lines and since when they are there. The model your assistant uses gets
            them with the rest. Chats don&apos;t. A change that comes of them always asks you first.
          </p>
          <p>
            Let the other app add each day at the top, under the time it was written, and leave the
            earlier days as they are. The newest day says how things stand. This is the layout PM
            knows:
          </p>
          <pre className="whitespace-pre-wrap font-mono text-[0.6875rem]">{LAYOUT}</pre>
        </Explain>
      }
      actions={
        log && (
          <div className="flex gap-2">
            {log.document && (
              <Button variant="tertiary" disabled={busy} onClick={() => void run(readWorkLog)}>
                {busy ? "Reading…" : "Read now"}
              </Button>
            )}
            <Button variant="tertiary" disabled={busy} onClick={() => void run(stopWorkLog)}>
              Stop and forget
            </Button>
          </div>
        )
      }
    >
      {error && (
        <Callout size="md" className="mb-3">
          {error}
        </Callout>
      )}
      {log === null && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => chooseWorkLog(link)).then((done) => done && setLink(""));
          }}
        >
          <Input
            data-dictation="off"
            className="min-w-48 flex-1"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            aria-label="Link to the document"
            placeholder="https://docs.google.com/document/d/…"
          />
          <Button type="submit" disabled={busy || !link.trim()}>
            {busy ? "Reading…" : "Use this document"}
          </Button>
        </form>
      )}
      {log && <Shown log={log} />}
    </DevPanel>
  );
}

function Shown({ log }: { log: WorkLog }) {
  return (
    <div className="flex flex-col gap-3 text-xs text-ink3">
      <div>
        <p className="text-sm font-medium text-ink">
          {log.document?.title ?? "PM no longer has this document."}
        </p>
        <p>
          {log.updated && (
            <>
              Written <span className="font-num">{formatDateTime(log.updated)}</span>.{" "}
            </>
          )}
          {log.read_at && (
            <>
              Checked <span className="font-num">{formatDateTime(log.read_at)}</span>.{" "}
            </>
          )}
          {log.remembered_since && (
            <>
              PM remembers <span className="font-num">{log.remembered}</span>{" "}
              {log.remembered === 1 ? "line" : "lines"} since{" "}
              <span className="font-num">{formatDate(log.remembered_since)}</span>.
            </>
          )}
        </p>
        {log.age && <p>Note: {log.age}.</p>}
      </div>
      {log.error && <Callout>PM couldn&apos;t read it the last time. {log.error}</Callout>}
      {PARTS.map(({ part, label }) => {
        const lines = log.lines.filter((l) => l.part === part);
        return (
          lines.length > 0 && (
            <div key={part}>
              <h4 className="font-semibold text-ink2">{label}</h4>
              <ul className="mt-1 divide-y divide-rule">
                {lines.map((l, i) => (
                  <li key={i} className="break-words py-1 text-ink2">
                    {l.text}
                    {l.since && (
                      <span className="text-ink3">
                        {" "}
                        since <span className="font-num">{formatDate(l.since)}</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )
        );
      })}
    </div>
  );
}
