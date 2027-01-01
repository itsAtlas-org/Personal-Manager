// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Data & Security › What PM records: PM's own record on this computer (`own_record.rs`), its
// switch, the report made from it, and the button that deletes it. The Developer tab shows the same under Logs.

import { useCallback, useEffect, useState } from "react";
import { useKeepRead, useLastRead } from "../../lib/kept";
import { deleteOwnRecord, ownRecordState, setOwnRecord, setOwnRecordActions } from "../../lib/ipc";
import { recordActions } from "../../lib/ownRecord";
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
  if (r.did > 0 || r.minutes > 0) {
    parts.push(
      sayCount(r.did, "{n} thing you did", "{n} things you did"),
      sayCount(r.minutes, "{n} minute of use", "{n} minutes of use"),
    );
  }
  return say("Since {day}: {what}.", {
    day: formatDateLocal(new Date(r.since * 1000)),
    what: sayCommas(parts),
  });
}

export function RecordSettings() {
  const [record, setRecord] = useState<OwnRecord | null>(useLastRead("record", null));
  useKeepRead("record", record);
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
        label={say("Record failures and slow moments")}
        emphasis="strong"
        spacing="none"
        description={say(
          "For a report you can send to whoever fixes PM. Nothing private is in that report: no names, words, files or accounts. PM never sends anything itself.",
        )}
        explain={
          <Explain title={say("What does PM record?")}>
            <p>
              {say(
                "What failed, what took over a second, when the window stood still, and whether PM closed properly. With each: the time, the tab, and the place in PM’s code.",
              )}
            </p>
            <p>
              {say(
                "What you do in PM is only recorded with the second switch on: which tabs you use and for how long, and what you have PM do, by its name in PM’s code. The report to send never has it.",
              )}
            </p>
            <p>
              {say(
                "Not the words of your mails, documents or chats. An error’s own text can name a file, a project or an account, so it is only ever in a report you make for yourself.",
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
            onChange={(on) => void run(() => turn(on))}
          />
        )}
      </SettingRow>
      <SettingRow
        label={say("Record what I do in PM")}
        description={say(
          "For yourself, or if you work on PM or a mod: which tabs you use, what you have PM do, and when. Not your words or names. The report to send leaves it out.",
        )}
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
        <Button
          variant="secondary"
          disabled={(empty && !record?.asked) || busy}
          onClick={() => setReport(true)}
        >
          {say("Make a report…")}
        </Button>
        <Button variant="tertiary" disabled={empty || busy} onClick={() => setAsking(true)}>
          {say("Delete the record…")}
        </Button>
      </div>
      {report && (
        <RecordReport
          hasActions={(record?.did ?? 0) > 0 || (record?.minutes ?? 0) > 0}
          hasAsked={(record?.asked ?? 0) > 0}
          onClose={() => setReport(false)}
        />
      )}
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
