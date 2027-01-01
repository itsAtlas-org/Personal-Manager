// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Trips out of the person's own list: notes, a table, a Notion export. They see the text before a model reads it, and
// afterwards what became of each line. Nothing is kept before they say so, and no line is passed over without a word.

import { useRef, useState } from "react";
import { Button, Callout, Collapsible, Dialog } from "../../../../src/kit";
import { formatNumber } from "../../../../src/kit/lib/format";
import { wholeLines, wordsIn } from "../../../../src/kit/lib/documentTables";
import { useTickRun } from "../../../../src/kit/lib/useTickRun";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { linesOf, LIST_MOST, partsOf, textOf, type Line } from "../asking/list";
import { readList, withLines, type ListRead, type Made } from "../asking/readList";
import { notThere } from "../exports/ownFile";
import { ExportError } from "../exports/read";
import { PmError } from "../lib/pm";
import { tripName } from "../trips/trip";
import type { TravelStore } from "../trips/types";
import { Choice, RunHint } from "./Choice";
import { Field } from "./Field";
import { aboutOwn } from "./ImportDialog";
import { OnlineChoice, Refused } from "./OnlineChoice";
import { useAsking, type Progress } from "./useAsking";
import { countText } from "./words";

const FAILED = say("That file couldn't be read. Choose it again.");

const CUT = say(
  "That document is longer than PM hands over at once, so only its first part is here. Paste the rest.",
);

interface Found extends ListRead {
  /** So many more are in Travel already. */
  there: number;
}

export function ListDialog({ store, onClose }: { store: TravelStore; onClose: () => void }) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [without, setWithout] = useState<ReadonlySet<Made>>(new Set());
  const [withNote, setWithNote] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  const { online, setOnline, progress, error, setError, run, stop } = useAsking();

  const questions = partsOf(linesOf(text)).length;

  const add = (more: string) =>
    setText((was) => (was.trim() === "" ? more : `${was.trimEnd()}\n\n${more}`));

  const open = async (files: readonly File[]) => {
    setError(null);
    try {
      add(await textOf(files));
    } catch (failed) {
      setError(new PmError(failed instanceof ExportError ? failed.message : FAILED));
    }
  };

  const openDocument = async () => {
    setError(null);
    try {
      await store.askForList(({ text, cut }) => {
        add(wordsIn(wholeLines(text, cut)));
        if (cut) setError(new PmError(CUT));
      });
    } catch (failed) {
      setError(failed instanceof PmError ? failed : new PmError(FAILED));
    }
  };

  /** Read these lines, and put what comes of them with what there is. */
  const read = (lines: readonly Line[], before: Found | null) =>
    void run(
      (asking) => readList(lines, asking),
      (got) => {
        const { fresh, there } = notThere(
          got.made.map(({ trip }) => trip),
          store.get().trips,
        );
        setFound({
          made: [...(before?.made ?? []), ...got.made.filter(({ trip }) => fresh.includes(trip))],
          left: got.left,
          heads: [...(before?.heads ?? []), ...got.heads],
          why: got.why,
          there: (before?.there ?? 0) + there,
        });
      },
    );

  const keep = ({ made }: Found) => {
    const wanted = made.filter((one) => !without.has(one));
    store.addFromFile(wanted.map((one) => (withNote ? withLines(one) : one.trip)));
    onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Bring in your own list")}
      footer={
        progress !== null ? (
          <Button onClick={stop}>{say("Stop")}</Button>
        ) : (
          <>
            <Button variant="tertiary" onClick={onClose}>
              {say("Cancel")}
            </Button>
            {found === null ? (
              <Button
                variant="primary"
                disabled={questions === 0}
                onClick={() => read(linesOf(text), null)}
              >
                {say("Read the list")}
              </Button>
            ) : (
              <>
                <Button variant="tertiary" onClick={() => setFound(null)}>
                  {say("Back to the list")}
                </Button>
                <Button
                  variant="primary"
                  disabled={found.made.every((one) => without.has(one))}
                  onClick={() => keep(found)}
                >
                  {say("Keep them")}
                </Button>
              </>
            )}
          </>
        )
      }
    >
      <input
        ref={input}
        type="file"
        multiple
        accept=".txt,.md,.markdown,.csv,.tsv,.zip,.xlsx"
        aria-label={say("Files with your list")}
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length > 0) void open(files);
        }}
      />
      <div data-help="travel-list" className="mt-4 space-y-4 text-sm leading-relaxed text-ink2">
        {error !== null && <Refused error={error} online={online} />}
        {progress !== null ? (
          <AskingLine {...progress} />
        ) : found === null ? (
          <>
            <p>
              {say(
                "Notes, a table or a Notion export, in any language. A model makes trips of it, and you look at them before anything is kept.",
              )}
            </p>
            <Field label={say("Your list")} about={say("Take out what nobody else should read.")}>
              {(field) => (
                <textarea
                  {...field}
                  className="pm-input pm-scrollbars w-full resize-y rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 text-sm text-ink2 outline-none transition focus:border-accent-text"
                  rows={10}
                  maxLength={LIST_MOST}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              )}
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => input.current?.click()}>{say("Choose files")}</Button>
              <Button onClick={() => void openDocument()}>{say("From a document…")}</Button>
            </div>
            <OnlineChoice online={online} onChange={setOnline} />
            {questions > 1 && (
              <p className="text-xs text-ink3">
                {say(
                  "This goes to the model in {n} parts, one after the other. On this computer a part can take a minute or more.",
                  { n: formatNumber(questions) },
                )}
              </p>
            )}
          </>
        ) : (
          <>
            <Trips
              {...found}
              isOn={(one) => !without.has(one)}
              onTick={(some, on) => {
                const next = new Set(without);
                for (const one of some) {
                  if (on) next.delete(one);
                  else next.add(one);
                }
                setWithout(next);
              }}
            />
            {found.made.length > 0 && (
              <Choice
                kind="checkbox"
                checked={withNote}
                onChange={(event) => setWithNote(event.target.checked)}
                title={say("Put the lines of your list in each trip's note")}
                about={say("So what the model passed over is still there.")}
              />
            )}
            <Left {...found} onAgain={() => read(found.left, found)} />
          </>
        )}
      </div>
    </Dialog>
  );
}

/** How far the model is. */
export const AskingLine = ({ done, all }: Progress) => (
  <p role="status">
    {all < 2
      ? say("The model is reading. This can take a minute or more.")
      : say("The model is reading part {n} of {all}. Each can take a minute or more.", {
          n: formatNumber(done + 1),
          all: formatNumber(all),
        })}
  </p>
);

function Trips({
  made,
  there,
  isOn,
  onTick,
}: Found & { isOn: (one: Made) => boolean; onTick: (some: readonly Made[], on: boolean) => void }) {
  const { tick } = useTickRun(made, onTick);
  return (
    <>
      <p role="status">
        {made.length === 0
          ? there === 0
            ? say("The model found no trip in your list.")
            : say("Travel has every trip in your list already.")
          : say("Found {trips}. A model can be wrong: compare each with its lines.", {
              trips: countText(made.length, "trip"),
            })}{" "}
        {made.length > 0 &&
          there > 0 &&
          sayCount(there, "{n} more is in Travel already.", "{n} more are in Travel already.", {
            n: formatNumber(there),
          })}
      </p>
      {made.length > 0 && (
        <fieldset>
          <legend className="mb-1 text-xs font-medium text-ink2">{say("Trips")}</legend>
          <RunHint of={made.length} />
          <ul className="pm-scrollbars max-h-96 space-y-3 overflow-y-auto">
            {made.map((one, n) => (
              <li key={n} className="space-y-1">
                <Choice
                  kind="checkbox"
                  checked={isOn(one)}
                  onChange={(event) => tick(event, one, event.target.checked)}
                  title={tripName({ ...one.trip, id: "", cover: "" })}
                  about={aboutOwn(one.trip)}
                />
                <div className="space-y-1 pl-5 text-xs">
                  {one.check.map((what) => (
                    <p key={what} className="break-words text-st-due">
                      {what}
                    </p>
                  ))}
                  <Lines of={one.lines} />
                </div>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
    </>
  );
}

const Lines = ({ of }: { of: readonly Line[] }) => (
  <ul className="space-y-0.5 border-l-2 border-rule pl-2 text-ink3">
    {of.map(({ n, text }) => (
      <li key={n} className="line-clamp-3 break-words">
        {text}
      </li>
    ))}
  </ul>
);

/** What no trip was made of. */
function Left({ left, heads, why, onAgain }: Found & { onAgain: () => void }) {
  return (
    <>
      {left.length > 0 && (
        <Callout tone="warning" size="md">
          <p>
            {sayCount(
              left.length,
              "{n} line is in none of the trips:",
              "{n} lines are in none of the trips:",
              { n: formatNumber(left.length) },
            )}
          </p>
          <ul
            aria-label={say("Lines in none of the trips")}
            className="pm-scrollbars my-2 max-h-48 space-y-1 overflow-y-auto"
          >
            {left.map(({ n, text }) => (
              <li key={n} className="break-words">
                {text}
              </li>
            ))}
          </ul>
          {why !== null && <p className="mb-2">{why}</p>}
          <Button size="sm" onClick={onAgain}>
            {say("Ask about these again")}
          </Button>
        </Callout>
      )}
      {heads.length > 0 && (
        <Collapsible
          title={say("Read only as headings ({n})", { n: formatNumber(heads.length) })}
          defaultOpen={false}
        >
          <div className="pt-2 text-xs">
            <Lines of={heads} />
          </div>
        </Collapsible>
      )}
    </>
  );
}
