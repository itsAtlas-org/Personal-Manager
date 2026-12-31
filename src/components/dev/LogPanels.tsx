// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Developer mode: the two logs that help to find out why PM did something wrong, each with its switch (Atlas,
// 31-12-2026). The assistant's holds what was typed in the Focus box, word for word, so it is off until somebody
// turns it on here, and takes nothing while developer mode is off (`own_record/asked.rs`). The debugging log is
// PM's own record, the one in Settings › Data & Security › What PM records.

import { useCallback, useEffect, useState } from "react";
import { formatDateTime } from "../../lib/format";
import { askedLog, forgetAsked, setAskedLog } from "../../lib/ipc";
import type { AskedLine, AskedLog } from "../../lib/types";
import { RecordSettings } from "../settings/RecordSettings";
import { Button, Callout, ConfirmDialog, SettingRow, Toggle } from "../ui";
import { DevPanel } from "./DevPanel";

const when = (seconds: number) => formatDateTime(new Date(seconds * 1000).toISOString());

export function AssistantLogPanel() {
  const [log, setLog] = useState<AskedLog | null>(null);
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (work?: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work?.();
      setLog(await askedLog());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setClearing(false);
    }
  }, []);
  useEffect(() => void run(), [run]);

  async function copy(line: AskedLine) {
    setError(null);
    try {
      await navigator.clipboard.writeText(line.text);
      setCopied(line.id);
    } catch {
      setError("PM couldn't copy it. Use a report instead: it can hold these lines too.");
    }
  }

  const lines = log?.lines ?? [];
  return (
    <DevPanel
      title="Assistant log"
      helpId="dev-assistant-log"
      subtitle="Each line you type in the Focus box, what the model made of it, what PM suggested or answered, and what you did with that."
      actions={
        <div className="flex gap-2">
          <Button variant="tertiary" disabled={busy} onClick={() => void run()}>
            Refresh
          </Button>
          <Button
            variant="tertiary"
            disabled={busy || lines.length === 0}
            onClick={() => setClearing(true)}
          >
            Clear…
          </Button>
        </div>
      }
    >
      <SettingRow
        label="Keep a log of what I ask the assistant"
        spacing="none"
        description="Word for word, in PM's encrypted store on this computer, for 90 days. PM never sends it. Backups don't have it."
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={log?.on ?? false}
            disabled={log === null || busy}
            onChange={(on) => void run(() => setAskedLog(on))}
          />
        )}
      </SettingRow>
      {error && <Callout className="mt-3">{error}</Callout>}
      {log && lines.length === 0 && (
        <p className="mt-3 text-xs text-ink3">
          {log.on
            ? "Nothing yet. Ask the assistant something in Focus, then press Refresh."
            : "Nothing is logged while this is off."}
        </p>
      )}
      {lines.length > 0 && (
        <ul className="mt-3 max-h-[28rem] divide-y divide-rule overflow-y-auto">
          {lines.map((line) => (
            <li key={line.id} className="py-2 text-xs">
              <details>
                <summary className="cursor-pointer [overflow-wrap:anywhere] text-sm text-ink">
                  {line.line}
                  <span className="ml-2 font-num text-xs text-ink3">{when(line.at)}</span>
                </summary>
                <ol className="mt-1 flex flex-col gap-1 pl-4">
                  {line.steps.map((step, i) => (
                    <li key={i} className="text-ink2">
                      <span className="text-ink3">{step.label}</span>
                      {step.said && (
                        <span className="block font-mono [overflow-wrap:anywhere] whitespace-pre-wrap">
                          {step.said}
                        </span>
                      )}
                    </li>
                  ))}
                  {line.steps.length === 0 && <li className="text-ink3">Nothing came of it.</li>}
                </ol>
                <div className="mt-2 flex gap-2 pl-4">
                  <Button size="sm" onClick={() => void copy(line)}>
                    {copied === line.id ? "Copied" : "Copy"}
                  </Button>
                  <Button
                    size="sm"
                    variant="tertiary"
                    disabled={busy}
                    onClick={() => void run(() => forgetAsked(line.id))}
                  >
                    Delete
                  </Button>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
      {log && log.count > lines.length && (
        <p className="mt-2 text-xs text-ink3">
          The newest {lines.length} of {log.count}. A report can hold the others.
        </p>
      )}
      <ConfirmDialog
        open={clearing}
        title="Clear the assistant log?"
        confirmLabel="Clear"
        danger
        busy={busy}
        initialFocus="cancel"
        onConfirm={() => void run(() => forgetAsked(null))}
        onClose={() => setClearing(false)}
      >
        Every line in this log goes. What the assistant did and answered stays where it is.
      </ConfirmDialog>
    </DevPanel>
  );
}

export function DebugLogPanel() {
  return (
    <DevPanel
      title="Debugging log"
      helpId="settings-record"
      subtitle="PM's own record: what failed, what was slow and how PM closed. The same switches are in Settings, Data & Security."
    >
      <RecordSettings />
    </DevPanel>
  );
}
