// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Questions out of a document, or out of notes that are pasted here. What the words themselves give (headings, "term:
// meaning") is found without a model; one can be asked for questions of its own, when the person wants that.
// Nothing is taken that isn't ticked.

import { useMemo, useState } from "react";
import { Button, Callout, Dialog } from "../../../../src/kit";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { findQuestions } from "../asking/questions";
import type { Paper } from "../lib/pm";
import { pointsIn, type PointDraft } from "../recall/notes";
import { Choice } from "./Choice";
import { Field } from "./Field";
import { OnlineChoice, Refused } from "./OnlineChoice";
import { TextBox } from "./TextBox";
import { useAsking } from "./useAsking";
import { inOneLine } from "./words";

const NOTES_MOST = 100_000;

export function TakeDialog({
  paper,
  onAdd,
  onClose,
}: {
  /** The document that was picked, or null to paste something. */
  paper: Paper | null;
  onAdd: (points: PointDraft[]) => void;
  onClose: () => void;
}) {
  const [notes, setNotes] = useState("");
  const text = paper?.text ?? notes;
  const [asked, setAsked] = useState<PointDraft[] | null>(null);
  const [why, setWhy] = useState<string | null>(null);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const asking = useAsking();
  // The title over a document's text says nothing to learn.
  const title = paper?.title;
  const found = useMemo(
    () => pointsIn(text).filter(({ front, back }) => back !== "" || front !== title),
    [text, title],
  );
  const offered = asked ?? found;
  const taken = offered.filter(({ front }) => !left.has(front));

  const ask = () =>
    void asking.run(
      (how) => findQuestions(text, how),
      ({ drafts, why }) => {
        setWhy(why ?? (drafts.length === 0 ? say("The model found nothing to ask.") : null));
        if (drafts.length > 0) {
          setAsked(drafts);
          setLeft(new Set());
        }
      },
    );

  return (
    <Dialog
      open
      onClose={onClose}
      title={
        paper === null ? say("From your notes") : say("From “{title}”", { title: paper.title })
      }
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" disabled={taken.length === 0} onClick={() => onAdd(taken)}>
            {taken.length === 0 ? say("Add") : sayCount(taken.length, "Add {n}", "Add {n}")}
          </Button>
        </>
      }
    >
      <div className="mt-4 space-y-4">
        {paper === null && (
          <Field
            label={say("Paste or write your notes")}
            about={say(
              "A line each, such as “Mitosis: one cell becomes two”. Headings become points of their own.",
            )}
          >
            {(field) => (
              <TextBox
                {...field}
                rows={6}
                value={notes}
                maxLength={NOTES_MOST}
                onChange={(event) => {
                  setNotes(event.target.value);
                  setAsked(null);
                }}
              />
            )}
          </Field>
        )}
        {paper?.cut === true && (
          <Callout tone="info" size="sm">
            {say("It is long, so only its beginning is here.")}
          </Callout>
        )}
        {text.trim() !== "" && (
          <div className="space-y-2 rounded-[var(--radius-sm)] border border-border p-3">
            <div className="flex flex-wrap items-center gap-2">
              {asking.progress === null ? (
                <Button size="sm" onClick={ask}>
                  {say("Let an AI write questions")}
                </Button>
              ) : (
                <>
                  <span role="status" className="text-sm text-ink2">
                    {asking.progress.all > 1
                      ? say("Reading part {n} of {all}…", {
                          n: asking.progress.done + 1,
                          all: asking.progress.all,
                        })
                      : say("Reading…")}
                  </span>
                  <Button size="sm" onClick={asking.stop}>
                    {say("Stop")}
                  </Button>
                </>
              )}
              {asked !== null && (
                <Button size="sm" variant="tertiary" onClick={() => setAsked(null)}>
                  {say("Back to what the notes say")}
                </Button>
              )}
            </div>
            <div className="text-sm">
              <OnlineChoice online={asking.online} onChange={asking.setOnline} />
            </div>
            {asking.error !== null && <Refused error={asking.error} online={asking.online} />}
            {why !== null && <p className="text-xs text-ink3">{why}</p>}
          </div>
        )}
        {offered.length > 0 ? (
          <div role="group" aria-label={say("What to take")} className="space-y-2 text-sm">
            {asked !== null && (
              <p className="text-xs text-ink3">
                {say("An AI wrote these. Check them before you learn them.")}
              </p>
            )}
            {offered.map(({ front, back }) => (
              <Choice
                key={front}
                kind="checkbox"
                checked={!left.has(front)}
                title={front}
                about={inOneLine(back)}
                onChange={() => {
                  const next = new Set(left);
                  if (!next.delete(front)) next.add(front);
                  setLeft(next);
                }}
              />
            ))}
          </div>
        ) : (
          text.trim() !== "" && (
            <p className="text-sm text-ink3">{say("Nothing to take was found in it.")}</p>
          )
        )}
      </div>
    </Dialog>
  );
}
