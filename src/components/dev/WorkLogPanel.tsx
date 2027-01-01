// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Developer mode: a trial of telling the assistant what goes on in the user's other AI apps. Each of them
// writes a few status lines into a Google document of its own every day, and PM reads that through the
// connected Drive (`assistant/work_log.rs`). Set up, looked at and stopped here. What a document says is
// other people's text, so it is drawn as plain text.

import { useCallback, useEffect, useState } from "react";
import { formatDate, formatDateTime } from "../../lib/format";
import { chooseWorkLog, readWorkLog, stopWorkLog, workLogState } from "../../lib/ipc";
import { WORK_PARTS } from "../../lib/entryFiling";
import { WORK_LOG_APPS, workLogPrompt } from "./workLogPrompt";
import type { WorkLog } from "../../lib/types";
import { Button, Callout, CopyLinkButton, Explain, Input, Select } from "../ui";
import { DevPanel } from "./DevPanel";

const OTHER = WORK_LOG_APPS.length - 1;

export function WorkLogPanel() {
  // Undefined until PM has answered.
  const [logs, setLogs] = useState<WorkLog[] | undefined>(undefined);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (work: () => Promise<WorkLog[]>) => {
    setBusy(true);
    setError(null);
    try {
      setLogs(await work());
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
      subtitle="Google documents that Claude, ChatGPT, Gemini or another AI app keep up to date, for the assistant to read."
      explain={
        <Explain title="How does this work?">
          <p>
            Each app writes a document of its own, in a Drive you connected to PM. While the
            assistant is on, PM asks about once an hour whether one changed, and before it plans
            your day, and reads it when it did. No AI model is used for that.
          </p>
          <p>
            PM remembers the lines and since when they are there. The model your assistant uses gets
            them with the rest. Chats don&apos;t. A change that comes of them always asks you first.
          </p>
          <p>
            The prompt you copy here asks for the state of your work and for nothing private. Look
            at the first entry yourself, and change the prompt if it says more than you want.
          </p>
        </Explain>
      }
    >
      {error && (
        <Callout size="md" className="mb-3">
          {error}
        </Callout>
      )}
      {logs && (
        <div className="flex flex-col gap-4">
          {logs.map((log) => (
            <div key={log.file} className="flex flex-col gap-2 border-b border-rule pb-4">
              <Shown log={log} />
              <div className="-ml-3 flex flex-wrap">
                {log.document && (
                  <Button
                    variant="tertiary"
                    disabled={busy}
                    aria-label={`Read now: ${nameOf(log)}`}
                    onClick={() => void run(() => readWorkLog(log.file))}
                  >
                    {busy ? "Reading…" : "Read now"}
                  </Button>
                )}
                <Button
                  variant="tertiary"
                  disabled={busy}
                  aria-label={`Stop and forget: ${nameOf(log)}`}
                  onClick={() => void run(() => stopWorkLog(log.file))}
                >
                  Stop and forget
                </Button>
              </div>
            </div>
          ))}
          {logs.length === 0 || adding ? (
            <Add
              busy={busy}
              choose={async (link) => {
                const done = await run(() => chooseWorkLog(link));
                if (done) setAdding(false);
              }}
            />
          ) : (
            <div>
              <Button variant="secondary" onClick={() => setAdding(true)}>
                Add another app
              </Button>
            </div>
          )}
        </div>
      )}
    </DevPanel>
  );
}

const nameOf = (log: WorkLog) => log.app ?? log.document?.title ?? "a document that is gone";

/** The two steps to a new log: the prompt for the app, and the link that comes of it. */
function Add({ busy, choose }: { busy: boolean; choose: (link: string) => Promise<void> }) {
  const [app, setApp] = useState(0);
  const [other, setOther] = useState("");
  const [link, setLink] = useState("");
  const isOther = app === OTHER;
  const name = isOther ? other.trim() : WORK_LOG_APPS[app].name;
  return (
    <ol className="flex list-decimal flex-col gap-3 pl-4 text-xs text-ink3">
      <li>
        <p className="text-ink2">Have the app write a log. Copy the prompt and paste it there.</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <Select
            compact
            aria-label="Which app"
            value={app}
            onChange={(e) => setApp(Number(e.target.value))}
          >
            {WORK_LOG_APPS.map((a, i) => (
              <option key={a.name} value={i}>
                {a.name}
              </option>
            ))}
          </Select>
          {isOther && (
            <Input
              data-dictation="off"
              className="w-40"
              value={other}
              onChange={(e) => setOther(e.target.value)}
              aria-label="The app's name"
              placeholder="Its name"
            />
          )}
          <CopyLinkButton
            url={workLogPrompt(name)}
            what="prompt"
            variant="secondary"
            disabled={!name}
          />
        </div>
        <p className="mt-1.5">{WORK_LOG_APPS[app].needs}</p>
      </li>
      <li>
        <p className="text-ink2">
          Paste the link to the document it made, once PM&apos;s sync has found it.
        </p>
        <form
          className="mt-1.5 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void choose(link);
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
      </li>
    </ol>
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
      {WORK_PARTS.map(({ part, label }) => {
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
