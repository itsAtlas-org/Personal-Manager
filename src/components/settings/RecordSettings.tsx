// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Data & Security › What PM records: PM's own record on this computer (`own_record.rs`), its
// switch, the report made from it, and the button that deletes it.

import { useCallback, useEffect, useState } from "react";
import { deleteOwnRecord, ownRecordState, setOwnRecord } from "../../lib/ipc";
import { formatDateLocal } from "../../lib/format";
import type { OwnRecord } from "../../lib/types";
import { Button, Callout, ConfirmDialog, Explain, SettingRow, Toggle } from "../ui";
import { RecordReport } from "./RecordReport";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

/** What is in the record, in one line. */
function recordLine(r: OwnRecord): string {
  if (r.since === null || r.runs === 0) return say("Nothing is recorded yet.");
  const parts = [
    sayCount(r.failures, "{n} failure", "{n} failures"),
    sayCount(r.slow, "{n} slow answer", "{n} slow answers"),
    sayCount(r.froze, "{n} freeze", "{n} freezes"),
    sayCount(
      r.cut,
      "{n} start that ended without closing",
      "{n} starts that ended without closing",
    ),
  ];
  return say("Since {day}: {what}.", {
    day: formatDateLocal(new Date(r.since * 1000)),
    what: sayCommas(parts),
  });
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
        label={say("Record failures and slow moments")}
        emphasis="strong"
        spacing="none"
        description={say("Only on this computer. PM never sends it anywhere.")}
        explain={
          <Explain title={say("What does PM record?")}>
            <p>
              {say(
                "What failed, what took over a second, when the window stood still, and whether PM closed properly. With each: the time, the tab, and the place in PM’s code.",
              )}
            </p>
            <p>
              {say(
                "Not the words of your mails, documents or chats. An error’s own text can name a file, a project or an account, so a report leaves it out unless you tick it.",
              )}
            </p>
            <p>
              {say(
                "It is kept in PM’s encrypted store for 90 days, then only as a count for each day. A small file beside it says whether PM closed properly. Backups and exports don’t have it.",
              )}
            </p>
          </Explain>
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={record?.on ?? true}
            disabled={record === null || busy}
            onChange={(on) => void run(() => setOwnRecord(on))}
          />
        )}
      </SettingRow>
      {error && <Callout className="mt-3">{error}</Callout>}
      {record && <p className="mt-3 text-xs text-ink3">{recordLine(record)}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={empty || busy} onClick={() => setReport(true)}>
          {say("Make a report…")}
        </Button>
        <Button variant="tertiary" disabled={empty || busy} onClick={() => setAsking(true)}>
          {say("Delete the record…")}
        </Button>
      </div>
      {report && <RecordReport onClose={() => setReport(false)} />}
      <ConfirmDialog
        open={asking}
        title={say("Delete what PM recorded?")}
        confirmLabel={say("Delete")}
        danger
        busy={busy}
        initialFocus="cancel"
        onConfirm={() => void run(deleteOwnRecord)}
        onClose={() => setAsking(false)}
      >
        {say("Everything PM recorded about itself on this computer goes. Nothing else does.")}
      </ConfirmDialog>
    </>
  );
}
