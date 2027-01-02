// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing in cards from Anki, or from a table of words as most other apps write it. It is read on this computer, shows
// which sets it has, and takes the ticked ones. Nothing is kept before that.

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Callout, Dialog } from "../../../../src/kit";
import { formatNumber } from "../../../../src/kit/lib/format";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { bring, type Taken } from "../anki/bring";
import { foundIn } from "../anki/cards";
import { inParts, signatureOf, type Found, type FoundSet } from "../anki/found";
import { AnkiError, openAnki, type AnkiFile, type Fault } from "../anki/package";
import { foundInTable, wordsOf } from "../anki/table";
import { newId } from "../lib/id";
import { reasonOf } from "../lib/shelf";
import type { RememberStore } from "../recall/store";
import { Choice } from "./Choice";
import { useRemember } from "./useRemember";

const KINDS = ".apkg,.colpkg,.txt,.tsv,.csv";
const TEXT_MOST = 50 * 1024 * 1024;

const FAULTS: Record<Fault, string> = {
  damaged: say("That file is damaged, or not all of it is there. Export it from Anki again."),
  "too-big": say("That file is too big. Export one deck at a time."),
  "not-anki": say("That isn't a deck from Anki, or a table of words."),
};

type Stage =
  | { is: "choosing"; problem: string | null }
  | { is: "reading"; done: number; all: number }
  | { is: "found"; found: Found; file: AnkiFile | null }
  | { is: "keeping"; done: number; all: number }
  | { is: "done"; taken: Taken };

const GONE = say("PM can't get at that file. Check that it is still there, then choose it again.");

/** A zip begins with these two letters. */
const isZip = async (file: File): Promise<boolean> => (await file.slice(0, 2).text()) === "PK";

/** What had to stay behind, or comes in with less, in a line each. */
const lacks = (found: Found): string[] =>
  [
    found.onlySound > 0 &&
      sayCount(
        found.onlySound,
        "{n} card is only a sound, and stays behind.",
        "{n} cards are only a sound, and stay behind.",
      ),
    found.empty > 0 &&
      sayCount(
        found.empty,
        "{n} card has an empty side, and stays behind.",
        "{n} cards have an empty side, and stay behind.",
      ),
    found.noSound > 0 &&
      sayCount(
        found.noSound,
        "{n} card comes without its sound.",
        "{n} cards come without their sound.",
      ),
    found.morePictures > 0 &&
      sayCount(
        found.morePictures,
        "{n} side has more than one picture: the first one comes.",
        "{n} sides have more than one picture: the first one comes.",
      ),
    found.noPicture > 0 &&
      sayCount(
        found.noPicture,
        "{n} picture isn't in the file.",
        "{n} pictures aren't in the file.",
      ),
  ].filter((line): line is string => line !== false);

export function ImportDialog({ store, onClose }: { store: RememberStore; onClose: () => void }) {
  const { decks } = useRemember(store);
  const [stage, setStage] = useState<Stage>({ is: "choosing", problem: null });
  const [without, setWithout] = useState<ReadonlySet<string>>(new Set());
  const [learnt, setLearnt] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  const stopped = useRef(false);
  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);
  const show = (next: Stage) => {
    if (!stopped.current) setStage(next);
  };

  const read = async (file: File) => {
    show({ is: "reading", done: 0, all: 0 });
    try {
      let anki: AnkiFile | null = null;
      let found: Found | null;
      if (await isZip(file)) {
        anki = await openAnki(file);
        found = await foundIn(anki, {
          now: Date.now(),
          newId,
          stopped: () => stopped.current,
          onProgress: (done, all) => show({ is: "reading", done, all }),
        });
      } else {
        if (file.size > TEXT_MOST) throw new AnkiError("too-big");
        const text = wordsOf(new Uint8Array(await file.arrayBuffer()));
        if (text === null) throw new AnkiError("not-anki");
        found = foundInTable(text, file.name.replace(/\.\w+$/, ""));
      }
      if (found === null) return;
      if (found.sets.length === 0) {
        const why = lacks(found);
        show({
          is: "choosing",
          problem: why.length > 0 ? why.join(" ") : say("There are no cards in that file."),
        });
      } else {
        setWithout(new Set());
        show({ is: "found", found: { ...found, sets: inParts(found.sets) }, file: anki });
      }
    } catch (error) {
      show({
        is: "choosing",
        // What the browser itself says when a file was moved, or may not be read.
        problem:
          error instanceof AnkiError
            ? FAULTS[error.fault]
            : error instanceof DOMException
              ? GONE
              : FAULTS.damaged,
      });
    }
  };

  const found = stage.is === "found" ? stage.found : null;
  const had = useMemo(
    () => new Set(decks.flatMap(({ items }) => items.map(signatureOf))),
    // What is kept changes only by this dialog while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [found],
  );
  /** The sets with what isn't here yet. */
  const fresh = useMemo(
    (): FoundSet[] =>
      (found?.sets ?? []).map(({ title, cards }) => ({
        title,
        cards: cards.filter(({ draft }) => !had.has(signatureOf(draft))),
      })),
    [found, had],
  );
  const chosen = fresh
    .filter(({ title, cards }) => cards.length > 0 && !without.has(title))
    .map((one) =>
      learnt ? one : { ...one, cards: one.cards.map((card) => ({ ...card, asks: {} })) },
    );
  const count = chosen.reduce((sum, { cards }) => sum + cards.length, 0);
  const hasLearnt = fresh.some(({ cards }) =>
    cards.some(({ asks }) => Object.keys(asks).length > 0),
  );
  const noRoom = found === null || count === 0 ? null : store.noRoomFor(chosen);

  const take = async () => {
    if (stage.is !== "found" || count === 0) return;
    show({ is: "keeping", done: 0, all: 0 });
    try {
      const taken = await bring(store, chosen, stage.file, stage.found.pictures, {
        stopped: () => stopped.current,
        onProgress: (done, all) => show({ is: "keeping", done, all }),
      });
      if (taken !== null) show({ is: "done", taken });
    } catch (error) {
      show({ is: "choosing", problem: reasonOf(error) });
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Bring in cards")}
      footer={
        stage.is === "done" ? (
          <Button variant="primary" onClick={onClose}>
            {say("Done")}
          </Button>
        ) : (
          <>
            <Button variant="tertiary" onClick={onClose}>
              {say("Cancel")}
            </Button>
            {found !== null && (
              <Button
                variant="primary"
                disabled={count === 0 || noRoom !== null}
                onClick={() => void take()}
              >
                {count === 0
                  ? say("Bring them in")
                  : sayCount(count, "Bring in {n} card", "Bring in {n} cards")}
              </Button>
            )}
          </>
        )
      }
    >
      <div className="mt-4 space-y-4 text-sm text-ink2">
        {stage.is === "choosing" && (
          <>
            <p>
              {say(
                "In Anki, choose Export from the File menu and keep “Anki Deck Package (.apkg)”. Tick “Include Media” for its pictures, and “Include Scheduling Information” to go on where you are there.",
              )}
            </p>
            <p>
              {say(
                "A text file works too, from Anki, Quizlet or a spreadsheet: a card on each line, with a tab, a semicolon or a comma between its two sides.",
              )}
            </p>
            <p className="text-xs text-ink3">
              {say("The file is read on this computer and sent nowhere.")}
            </p>
            {stage.problem !== null && (
              <Callout tone="warning" size="sm">
                {stage.problem}
              </Callout>
            )}
            <input
              ref={input}
              type="file"
              accept={KINDS}
              hidden
              aria-label={say("Choose a file")}
              onChange={({ target }) => {
                const file = target.files?.[0];
                target.value = "";
                if (file !== undefined) void read(file);
              }}
            />
            <Button variant="primary" onClick={() => input.current?.click()}>
              {say("Choose a file")}
            </Button>
          </>
        )}
        {stage.is === "reading" && (
          <p role="status">
            {stage.all === 0
              ? say("Reading the file…")
              : say("Reading the cards: {done} of {all}…", {
                  done: formatNumber(stage.done),
                  all: formatNumber(stage.all),
                })}
          </p>
        )}
        {stage.is === "keeping" && (
          <p role="status">
            {stage.all === 0
              ? say("Bringing them in…")
              : say(
                  "Keeping the pictures: {done} of {all}. Leave this tab open until it is done.",
                  { done: formatNumber(stage.done), all: formatNumber(stage.all) },
                )}
          </p>
        )}
        {stage.is === "done" && (
          <>
            <p role="status" className="text-base text-ink">
              {sayCount(stage.taken.cards, "{n} card is here.", "{n} cards are here.")}
            </p>
            <p>
              {say(
                "You get at most 20 new questions a day from each set. Change a set to get more or fewer.",
              )}
            </p>
            {stage.taken.lost > 0 && (
              <Callout tone="info" size="sm">
                {sayCount(
                  stage.taken.lost,
                  "{n} picture couldn't be opened or had no room.",
                  "{n} pictures couldn't be opened or had no room.",
                )}
              </Callout>
            )}
          </>
        )}
        {found !== null && (
          <>
            <div role="group" aria-label={say("What to take")} className="space-y-2">
              {fresh.map(({ title, cards }, at) => {
                const all = found.sets[at].cards.length;
                const known = all - cards.length;
                return (
                  <Choice
                    key={title}
                    kind="checkbox"
                    checked={cards.length > 0 && !without.has(title)}
                    title={title}
                    about={[
                      sayCount(all, "{n} card", "{n} cards"),
                      known === 0
                        ? ""
                        : sayCount(known, "{n} is here already", "{n} are here already"),
                    ]
                      .filter((text) => text !== "")
                      .join(" · ")}
                    onChange={() => {
                      const next = new Set(without);
                      if (!next.delete(title)) next.add(title);
                      setWithout(next);
                    }}
                  />
                );
              })}
            </div>
            {hasLearnt && (
              <div className="border-t border-rule pt-4">
                <Choice
                  kind="checkbox"
                  checked={learnt}
                  title={say("Go on where you are there")}
                  about={say(
                    "Each card comes back when it would have. Otherwise all of them begin anew.",
                  )}
                  onChange={(event) => setLearnt(event.target.checked)}
                />
              </div>
            )}
            {lacks(found).length > 0 && (
              <ul className="space-y-1 text-xs text-ink3">
                {lacks(found).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            {noRoom !== null && (
              <Callout tone="warning" size="sm">
                {noRoom}
              </Callout>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
