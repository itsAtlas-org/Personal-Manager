// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Data & Security › What PM records: PM's own record on this computer (`own_record.rs`), its
// switch, the report made from it, and the button that deletes it.

import { useCallback, useEffect, useState } from "react";
import { deleteOwnRecord, ownRecordState, setOwnRecord, setOwnRecordActions } from "../../lib/ipc";
import { recordActions } from "../../lib/ownRecord";
import { formatDateLocal } from "../../lib/format";
import type { OwnRecord } from "../../lib/types";
import { Button, Callout, ConfirmDialog, Explain, SettingRow, Toggle } from "../ui";
import { RecordReport } from "./RecordReport";

const times = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What is in the record, in one line. */
function recordLine(r: OwnRecord): string {
  if (r.since === null || r.runs === 0) return "Nothing is recorded yet.";
  const parts = [
    times(r.failures, "failure", "failures"),
    times(r.slow, "slow answer", "slow answers"),
    times(r.froze, "freeze", "freezes"),
    `${times(r.cut, "start", "starts")} that ended without closing`,
  ];
  if (r.did > 0 || r.minutes > 0) {
    parts.push(
      `${times(r.did, "thing", "things")} you did`,
      `${times(r.minutes, "minute", "minutes")} of use`,
    );
  }
  return `Since ${formatDateLocal(new Date(r.since * 1000))}: ${parts.join(", ")}.`;
}

export function RecordSettings() {
  const [record, setRecord] = useState<OwnRecord | null>(null);
  const [report, setReport] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(
    () =>
      ownRecordState()
        .then(setRecord)
        .catch((e) => setError(String(e))),
    [],
  );
  useEffect(() => void read(), [read]);

  async function turn(on: boolean) {
    await setOwnRecord(on);
    recordActions(on && record?.actions === true);
  }
  async function turnActions(on: boolean) {
    await setOwnRecordActions(on);
    recordActions(on);
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      await read();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  }

  const empty = !record || record.runs === 0;
  return (
    <>
      <SettingRow
        label="Record failures and slow moments"
        emphasis="strong"
        spacing="none"
        description="Only on this computer. PM never sends it anywhere."
        explain={
          <Explain title="What does PM record?">
            <p>
              What failed, what took over a second, when the window stood still, and whether PM
              closed properly. With each: the time, the tab, and the place in PM&rsquo;s code.
            </p>
            <p>
              What you do in PM is only recorded with the second switch on: which tabs you use and
              for how long, and what you have PM do, by its name in PM&rsquo;s code.
            </p>
            <p>
              Not the words of your mails, documents or chats. An error&rsquo;s own text can name a
              file, a project or an account, so a report leaves it out unless you tick it.
            </p>
            <p>
              It is kept in PM&rsquo;s encrypted store for 90 days, then only as a count for each
              day. A small file beside it says whether PM closed properly. Backups and exports
              don&rsquo;t have it.
            </p>
          </Explain>
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={record?.on ?? true}
            disabled={record === null || busy}
            onChange={(on) => void run(() => turn(on))}
          />
        )}
      </SettingRow>
      <SettingRow
        label="Record what I do in PM"
        description="Which tabs you use, what you have PM do, and when. Not your words or names."
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={record?.actions === true && record.on}
            disabled={record === null || busy || !record.on}
            onChange={(on) => void run(() => turnActions(on))}
          />
        )}
      </SettingRow>
      {error && <Callout className="mt-3">{error}</Callout>}
      {record && <p className="mt-3 text-xs text-ink3">{recordLine(record)}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={empty || busy} onClick={() => setReport(true)}>
          Make a report&hellip;
        </Button>
        <Button variant="tertiary" disabled={empty || busy} onClick={() => setAsking(true)}>
          Delete the record&hellip;
        </Button>
      </div>
      {report && (
        <RecordReport
          hasActions={(record?.did ?? 0) > 0 || (record?.minutes ?? 0) > 0}
          onClose={() => setReport(false)}
        />
      )}
      <ConfirmDialog
        open={asking}
        title="Delete what PM recorded?"
        confirmLabel="Delete"
        danger
        busy={busy}
        initialFocus="cancel"
        onConfirm={() => void run(deleteOwnRecord)}
        onClose={() => setAsking(false)}
      >
        Everything PM recorded about itself on this computer goes. Nothing else does.
      </ConfirmDialog>
    </>
  );
}
