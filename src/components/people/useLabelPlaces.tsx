// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Putting labels under labels, for the People tab: the "Put under…" dialog, a label dropped on another,
// and whether people added to a label under one are added to that one too. Whichever way a label is moved,
// what else is renamed is said before it is, and a name that is taken is said by name with nothing
// changed. Moving a label, or turning that switch on, adds nobody by itself, so afterwards PM offers once
// to add the people already in the labels below. A move's Undo waits for that answer, since its few
// seconds would run out behind the question, and takes back both.

import { useState, type ReactNode } from "react";
import {
  addBelowQuestion,
  alsoRenamedWords,
  clashWords,
  listed,
  notPutBackWords,
  stillOnWords,
} from "../../lib/labelChangeWords";
import {
  addPeopleBelowLabel,
  countPeopleBelowLabel,
  labelInherits,
  listLabels,
  moveLabel,
  previewLabelChange,
  unlabelPeople,
} from "../../lib/ipc";
import { errorWords } from "../../lib/people";
import { labelsAbove } from "../../lib/peopleLabels";
import { peopleCount } from "../../lib/peopleTransfer";
import type {
  ContactsAccount,
  LabelChangePreview,
  LabelGained,
  PersonLabel,
} from "../../lib/types";
import { ConfirmDialog } from "../ui";
import { PutUnderDialog } from "./PutUnderDialog";
import type { LabelFolds } from "./useLabelFolds";
import { say } from "../../kit/lib/words";

interface Input {
  labels: readonly PersonLabel[];
  folds: LabelFolds;
  /** The accounts linked now; null until they are read. */
  linked: readonly ContactsAccount[] | null;
  /** One write: a failure is said in words, and the tab reads again either way. */
  run: (write: () => Promise<unknown>) => Promise<boolean>;
  /** Read again after a write whose failure the dialog says itself. */
  refresh: () => void;
  note: (words: string) => void;
  /** Say what went wrong; null takes back what was said last. */
  problem: (words: string | null) => void;
  /** Show a notice with an Undo. */
  offerUndo: (words: string, undo: () => Promise<void>) => void;
}

export interface LabelPlaces {
  putUnder: (label: PersonLabel) => void;
  /** `ask`: ask before moving it, even when only it would be renamed. */
  drop: (label: PersonLabel, parentId: number | null, ask: boolean) => void;
  setInherit: (label: PersonLabel, on: boolean) => void;
  /** Open the folds a label is under, so one just put there is seen. */
  unfoldTo: (parent: PersonLabel) => void;
  /** A label has just gone under `parent` by its new name: show it there, and make the offer a move does. */
  wentUnder: (parent: PersonLabel) => void;
  dialogs: ReactNode;
}

/** What was just done, and how to take it back. */
interface Done {
  words: string;
  undo: () => Promise<void>;
}

/** Put a label back under the one it was under. Throws which label couldn't go back, and why. */
async function putBack(label: PersonLabel, was: PersonLabel | null): Promise<void> {
  try {
    await moveLabel(label.id, label.parent_id);
  } catch (err) {
    // The backend's own words name no label, and by now it may be another one that stands in the way.
    const now = await listLabels().catch(() => null);
    const parent = now?.find((l) => l.id === label.parent_id) ?? was;
    const because = (why: string) => notPutBackWords(label.short, parent?.name ?? null, why);
    for (const gone of [label, was]) {
      if (now && gone && !now.some((l) => l.id === gone.id))
        throw because(say("{x} has been deleted", { x: gone === label ? label.short : gone.name }));
    }
    if (now && was && labelsAbove(now, was.id).some((l) => l.id === label.id))
      throw notPutBackWords(
        label.short,
        was.name,
        say("{name} is now under {short}", { name: was.name, short: label.short }),
      );
    const change = { kind: "move", parent_id: label.parent_id } as const;
    const preview = await previewLabelChange(label.id, change).catch(() => null);
    if (preview?.clash)
      throw because(say("there is already a label called {clash}", { clash: preview.clash }));
    throw err;
  }
}

export function useLabelPlaces(input: Input): LabelPlaces {
  const { labels, folds, linked, run, refresh, note, problem, offerUndo } = input;
  const [moving, setMoving] = useState<PersonLabel | null>(null);
  // A drop to be asked about first: it renames more than the label, or may have been meant as a click.
  const [asking, setAsking] = useState<{
    label: PersonLabel;
    parentId: number | null;
    preview: LabelChangePreview;
  } | null>(null);
  // `moved`: the move the offer follows, whose Undo is shown once it is answered.
  const [offer, setOffer] = useState<{
    label: PersonLabel;
    people: number;
    moved: Done | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const labelOf = (id: number | null) => labels.find((l) => l.id === id) ?? null;
  const unfoldTo = (parent: PersonLabel) =>
    folds.set([parent, ...labelsAbove(labels, parent.id)], true);

  /** Offer to add the people of the labels below to one that takes them. No offer when there are none, or
   *  PM can't tell. */
  async function offerPeopleBelow(label: PersonLabel, moved: Done | null = null) {
    const people = label.inherit ? await countPeopleBelowLabel(label.id).catch(() => 0) : 0;
    if (people > 0) setOffer({ label, people, moved });
    else if (moved) offerUndo(moved.words, moved.undo);
  }

  /** The move itself. Throws what the backend refuses with. */
  async function move(label: PersonLabel, parentId: number | null, preview: LabelChangePreview) {
    problem(null);
    try {
      await moveLabel(label.id, parentId);
    } finally {
      refresh();
    }
    const parent = labelOf(parentId);
    const was = labelOf(label.parent_id);
    const words = parent
      ? say("{short} is now under {name}.", { short: label.short, name: parent.name })
      : say("{short} is now at the top level.", { short: label.short });
    let moved: Done | null = { words, undo: () => putBack(label, was) };
    // A label called "Friends/Hiking" at the top becomes plain "Hiking" under Friends, and taking it out
    // again wouldn't bring its old name back.
    if (parent && preview.name !== `${parent.name}/${label.short}`) {
      note(words);
      moved = null;
    }
    if (parent) {
      unfoldTo(parent);
      void offerPeopleBelow(parent, moved);
    } else if (moved) offerUndo(moved.words, moved.undo);
  }

  async function drop(label: PersonLabel, parentId: number | null, ask: boolean) {
    problem(null);
    try {
      const preview = await previewLabelChange(label.id, { kind: "move", parent_id: parentId });
      if (preview.clash !== null) problem(clashWords(preview.clash));
      else if (ask || alsoRenamedWords(preview, linked).length > 0)
        setAsking({ label, parentId, preview });
      else await move(label, parentId, preview);
    } catch (err) {
      problem(errorWords(err));
    }
  }

  async function confirmDrop() {
    if (!asking) return;
    setBusy(true);
    try {
      await move(asking.label, asking.parentId, asking.preview);
    } catch (err) {
      problem(errorWords(err));
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }

  async function setInherit(label: PersonLabel, on: boolean) {
    if (!(await run(() => labelInherits(label.id, on)))) return;
    note(
      on
        ? say("People you add to a label under {name} are now added to {name} too.", {
            name: label.name,
          })
        : say("People you add to a label under {name} are no longer added to {name}.", {
            name: label.name,
          }),
    );
    if (on) void offerPeopleBelow({ ...label, inherit: true });
  }

  async function addThem() {
    if (!offer) return;
    const { label, moved } = offer;
    setBusy(true);
    let gained: LabelGained[] = [];
    const ok = await run(async () => {
      gained = (await addPeopleBelowLabel(label.id)).filter((g) => g.people.length > 0);
    });
    setBusy(false);
    setOffer(null);
    if (!ok) {
      if (moved) offerUndo(moved.words, moved.undo);
      return;
    }
    const added = gained.find((g) => g.label_id === label.id)?.people.length ?? 0;
    const above = namesOf(gained.filter((g) => g.label_id !== label.id));
    const words = [
      ...(moved ? [moved.words] : []),
      say("Added {added} to {name}.", { added: peopleCount(added), name: label.name }),
      ...(above.length > 0 ? [say("Also added to {above}.", { above: listed(above) })] : []),
    ];
    // The label goes back first: where it can't, they stay with it.
    offerUndo(words.join(" "), async () => {
      try {
        await moved?.undo();
      } catch (err) {
        throw gained.length > 0 ? `${errorWords(err)} ${stillOn(gained)}` : err;
      }
      await takeOff(gained);
    });
  }

  const namesOf = (gained: readonly LabelGained[]) =>
    gained.flatMap((g) => labelOf(g.label_id)?.name ?? []);
  const stillOn = (gained: readonly LabelGained[]) =>
    stillOnWords(gained[0].people.length, namesOf(gained));

  /** Take people off the labels they were just put on, and off no other. Where that stops short, what is
   *  left of it can be undone again. */
  async function takeOff(gained: readonly LabelGained[]): Promise<void> {
    for (const [i, { label_id, people }] of gained.entries()) {
      try {
        await unlabelPeople(people, label_id);
      } catch (err) {
        const left = gained.slice(i);
        offerUndo(stillOn(left), () => takeOff(left));
        throw err;
      }
    }
  }

  function notNow() {
    if (offer?.moved) offerUndo(offer.moved.words, offer.moved.undo);
    setOffer(null);
  }

  const under = asking && labelOf(asking.parentId);
  const alsoRenamed = asking ? alsoRenamedWords(asking.preview, linked) : [];
  const dialogs = (
    <>
      {moving && (
        <PutUnderDialog
          label={moving}
          labels={labels}
          linked={linked}
          onSubmit={(parentId, preview) => move(moving, parentId, preview)}
          onClose={() => setMoving(null)}
        />
      )}
      <ConfirmDialog
        open={asking !== null}
        title={
          asking === null
            ? say("Move the label?")
            : under
              ? say("Put {name} under {name2}?", { name: asking.label.name, name2: under.name })
              : say("Take {name} out to the top level?", { name: asking.label.name })
        }
        confirmLabel={under ? say("Put it there") : say("Take it out")}
        busy={busy}
        helpId="people-labels"
        onConfirm={() => void confirmDrop()}
        onClose={() => setAsking(null)}
      >
        {alsoRenamed.length > 0
          ? alsoRenamed.join(" ")
          : asking?.preview.name &&
            say("Its whole name will be {name}.", { name: asking.preview.name })}
      </ConfirmDialog>
      <ConfirmDialog
        open={offer !== null}
        title={offer ? addBelowQuestion(offer.people, offer.label.name) : say("Add them?")}
        confirmLabel={say("Add them")}
        cancelLabel={say("Not now")}
        busy={busy}
        helpId="people-labels"
        onConfirm={() => void addThem()}
        onClose={notNow}
      >
        {offer
          ? say("They aren't on {name} itself yet. Clicking it shows them either way.", {
              name: offer.label.name,
            })
          : ""}
      </ConfirmDialog>
    </>
  );

  return {
    putUnder: setMoving,
    drop: (label, parentId, ask) => void drop(label, parentId, ask),
    setInherit: (label, on) => void setInherit(label, on),
    unfoldTo,
    wentUnder: (parent) => {
      unfoldTo(parent);
      void offerPeopleBelow(parent);
    },
    dialogs,
  };
}
