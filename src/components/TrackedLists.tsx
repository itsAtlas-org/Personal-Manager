// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The lists a project's milestones come from (#1706), over its milestones: when each was read, what went
// wrong, and the question about the rows that aren't in it any more. Names and tabs are outside text.

import { useState } from "react";
import { formatDateTime } from "../kit/lib/format";
import { say, sayCount } from "../kit/lib/words";
import { trackedRead, trackedSettle, trackedStop } from "../lib/ipc";
import { projectName } from "../lib/projectName";
import { useReader } from "../lib/reader";
import type { TrackAsk } from "../lib/tracking";
import type { TrackedList } from "../lib/types";
import { TrackDialog } from "./TrackDialog";
import { Button, Callout, ConfirmDialog, RadioChoice } from "./ui";

/** What the person is asked before milestones are let go of or removed. */
type Question = { about: "stop" | "gone"; list: TrackedList };

/** A spreadsheet's name, and its tab where that says more. */
const nameOf = ({ name, part }: TrackedList) => (part && part !== name ? `${name}, ${part}` : name);

export function TrackedLists({
  project,
  lists,
  onChanged,
}: {
  project: string;
  lists: TrackedList[];
  /** Milestones changed. */
  onChanged: () => void;
}) {
  const { openReaderById } = useReader();
  const [reading, setReading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<TrackAsk | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);

  async function run(work: () => Promise<void>) {
    setError(null);
    try {
      await work();
      onChanged();
    } catch (e) {
      setError(String(e));
    }
  }

  async function read(list: TrackedList) {
    setReading(list.id);
    await run(() => trackedRead(list.id));
    setReading(null);
  }

  if (lists.length === 0) return null;
  return (
    <div data-help="project-tracked" className="mt-2 text-xs text-ink3 [overflow-wrap:anywhere]">
      <ul className="flex flex-col gap-2">
        {lists.map((list) => {
          const gone = list.rows.filter((r) => r.gone).length;
          const document = list.document;
          return (
            <li key={list.id} className="border-l-2 border-rule pl-2">
              <p>
                {document !== null ? (
                  <button
                    type="button"
                    onClick={() => openReaderById(document)}
                    className="text-left text-ink2 underline hover:text-ink"
                  >
                    {nameOf(list)}
                  </button>
                ) : (
                  <span className="text-ink2">{nameOf(list)}</span>
                )}
              </p>
              <p>
                {sayCount(list.rows.length, "1 milestone", "{n} milestones")}
                {list.read_at && (
                  <> · {say("read {when}", { when: formatDateTime(list.read_at) })}</>
                )}
                {list.project !== project && (
                  <>
                    {" "}
                    ·{" "}
                    {say("its other rows go to {project}", { project: projectName(list.project) })}
                  </>
                )}
              </p>
              {document === null && (
                <p>{say("It isn't in PM any more, so PM can't read it again.")}</p>
              )}
              {list.error && <Callout className="mt-1">{list.error}</Callout>}
              {gone > 0 && (
                <div className="mt-1 flex flex-wrap items-center gap-x-1">
                  <span className="text-ink2">
                    {sayCount(
                      gone,
                      "1 row isn't in the list any more.",
                      "{n} rows aren't in the list any more.",
                    )}
                  </span>
                  <Button
                    size="xs"
                    variant="tertiary"
                    onClick={() => void run(() => trackedSettle(list.id, true))}
                  >
                    {say("Keep the milestones")}
                  </Button>
                  <Button
                    size="xs"
                    variant="tertiary"
                    onClick={() => setQuestion({ about: "gone", list })}
                  >
                    {say("Remove…")}
                  </Button>
                </div>
              )}
              <div className="mt-0.5 flex flex-wrap gap-x-1">
                {document !== null && (
                  <>
                    <Button
                      size="xs"
                      variant="tertiary"
                      disabled={reading !== null}
                      onClick={() => void read(list)}
                    >
                      {reading === list.id ? say("Reading…") : say("Read now")}
                    </Button>
                    <Button
                      size="xs"
                      variant="tertiary"
                      disabled={reading === list.id}
                      onClick={() =>
                        setAsk({
                          document,
                          name: list.name,
                          project: list.project,
                          part: list.part,
                        })
                      }
                    >
                      {say("Change…")}
                    </Button>
                  </>
                )}
                <Button
                  size="xs"
                  variant="tertiary"
                  disabled={reading === list.id}
                  onClick={() => setQuestion({ about: "stop", list })}
                >
                  {say("Stop…")}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {error && <Callout className="mt-2">{error}</Callout>}
      {ask && <TrackDialog ask={ask} onClose={() => setAsk(null)} />}
      {question && (
        <LetGo question={question} onClose={() => setQuestion(null)} onChanged={onChanged} />
      )}
    </div>
  );
}

/** Before PM stops tracking a list, or removes the milestones of the rows that went. */
function LetGo({
  question: { about, list },
  onClose,
  onChanged,
}: {
  question: Question;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [then, setThen] = useState<"keep" | "remove">("keep");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stopping = about === "stop";

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await (stopping ? trackedStop(list.id, then === "keep") : trackedSettle(list.id, false));
      onChanged();
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      title={stopping ? say("Stop tracking this list?") : say("Remove these milestones?")}
      confirmLabel={stopping ? say("Stop") : say("Remove")}
      danger={!stopping || then === "remove"}
      busy={busy}
      initialFocus="cancel"
      onConfirm={() => void confirm()}
      onClose={onClose}
    >
      <p className="font-medium text-ink [overflow-wrap:anywhere]">{nameOf(list)}</p>
      <p className="mt-2">
        {stopping
          ? say("PM doesn't read it any more. The spreadsheet stays as it is.")
          : say(
              "The milestones of the rows that aren't in the list any more go, with their place in the calendar. Tasks linked to them stay, without the link.",
            )}
      </p>
      {stopping && (
        <div className="mt-2">
          <RadioChoice
            name="tracked-stop"
            value="keep"
            current={then}
            onSelect={setThen}
            label={say("Keep the milestones")}
            detail={say("They are yours to edit from then on.")}
            disabled={busy}
          />
          <RadioChoice
            name="tracked-stop"
            value="remove"
            current={then}
            onSelect={setThen}
            label={say("Remove the milestones")}
            detail={say("In every project they are in. Tasks linked to them stay.")}
            disabled={busy}
          />
        </div>
      )}
      {error && <Callout className="mt-3">{error}</Callout>}
    </ConfirmDialog>
  );
}
