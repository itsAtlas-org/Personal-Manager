// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The forms for one thing to remember: a question with its answer, a day, and what is kept of a person.

import { useState } from "react";
import { Button, Input } from "../../../../src/kit";
import { factWords } from "../../../../src/kit/peoplePick";
import { say } from "../../../../src/kit/lib/words";
import { dayOfEvent } from "../recall/change";
import { tidyLine, tidyText } from "../recall/line";
import type { RememberStore } from "../recall/store";
import { FRONT_MOST, NOTE_MOST } from "../recall/stored";
import type { Coming, DateItem, Gap, Item, Person, Point, Steps } from "../recall/types";
import { draftOf, NOTHING, writtenOf } from "../recall/write";
import { CardFields } from "./CardFields";
import { Choice } from "./Choice";
import { DayField, type Chosen } from "./DayField";
import { Field } from "./Field";
import { FormDialog } from "./FormDialog";
import { TextBox } from "./TextBox";

interface Common {
  store: RememberStore;
  /** The set a new one goes into; null for what belongs to none. */
  deck: string | null;
  onClose: () => void;
}

/** What can be done with one that is there already. */
function Extra({
  item,
  store,
  onClose,
}: {
  item: Item | null;
  store: RememberStore;
  onClose: () => void;
}) {
  if (item === null) return null;
  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          store.stop(item.id, !item.stopped);
          onClose();
        }}
      >
        {item.stopped ? say("Ask me again") : say("Stop asking")}
      </Button>
      <Button
        variant="danger"
        onClick={() => {
          store.removeItem(item.id);
          onClose();
        }}
      >
        {say("Delete")}
      </Button>
    </>
  );
}

/** A question with its answer, a sentence with gaps, or steps in their order. A new one here is a question: the page for
 *  flashcards has the others. */
export function CardDialog({
  item,
  store,
  deck,
  onClose,
}: Common & { item: Point | Gap | Steps | null }) {
  const [written, setWritten] = useState(item === null ? NOTHING : writtenOf(item));
  const [tried, setTried] = useState(false);
  return (
    <FormDialog
      title={item === null ? say("Something to know") : say("Change it")}
      save={item === null ? say("Add") : say("Save")}
      extra={<Extra item={item} store={store} onClose={onClose} />}
      onClose={onClose}
      onSave={() => {
        setTried(true);
        const draft = draftOf(written);
        if (draft === null) return;
        if (item === null) store.addCard(deck, draft);
        else store.editCard(item.id, draft);
        onClose();
      }}
    >
      <CardFields written={written} onChange={setWritten} tried={tried} />
    </FormDialog>
  );
}

export function DateDialog({
  item,
  coming,
  store,
  deck,
  onClose,
}: Common & { item: DateItem | null; coming: readonly Coming[] | null }) {
  const [what, setWhat] = useState(item?.what ?? "");
  const [{ when, link }, setChosen] = useState<Chosen>({
    when: { start: item?.on ?? "", allDay: true },
    link: item?.link ?? null,
  });
  const [yearly, setYearly] = useState(item?.yearly ?? false);
  const [tried, setTried] = useState(false);
  const name = tidyLine(what, FRONT_MOST);
  const on = when === null || when.start === "" ? "" : dayOfEvent(when);
  return (
    <FormDialog
      title={item === null ? say("A day to remember") : say("Change the day")}
      save={item === null ? say("Add") : say("Save")}
      extra={<Extra item={item} store={store} onClose={onClose} />}
      onClose={onClose}
      onSave={() => {
        setTried(true);
        if (name === "" || on === "") return;
        const date = { what: name, on, yearly, link };
        if (item === null) store.addDate(deck, date);
        else store.editDate(item.id, date);
        onClose();
      }}
    >
      <Field
        label={say("What is it?")}
        fault={tried && name === "" ? say("Write what happens that day.") : null}
      >
        {(field) => (
          <Input
            {...field}
            value={what}
            maxLength={FRONT_MOST}
            autoComplete="off"
            placeholder={say("Wedding anniversary")}
            onChange={(event) => setWhat(event.target.value)}
          />
        )}
      </Field>
      <DayField
        label={say("When?")}
        chosen={{ when, link }}
        coming={coming}
        fault={tried && on === "" ? say("Type a date, such as 14-02-2027.") : null}
        onChange={setChosen}
        onEvent={(event) => {
          if (what.trim() === "") setWhat(event.title);
        }}
      />
      <Choice
        kind="checkbox"
        checked={yearly}
        title={say("It comes back every year")}
        about={say("Like a birthday. You see it on Focus from a week before.")}
        onChange={(event) => setYearly(event.target.checked)}
      />
    </FormDialog>
  );
}

export function PersonDialog({ item, store, onClose }: Omit<Common, "deck"> & { item: Person }) {
  const [note, setNote] = useState(item.note);
  return (
    <FormDialog
      title={item.name}
      save={say("Save")}
      extra={<Extra item={item} store={store} onClose={onClose} />}
      onClose={onClose}
      onSave={() => {
        store.editNote(item.id, tidyText(note, NOTE_MOST));
        onClose();
      }}
    >
      {item.facts.length > 0 && (
        <dl className="space-y-1 text-sm text-ink2">
          {item.facts.map(factWords).map(({ about, said }, at) => (
            <div key={at} className="flex gap-2">
              <dt className="w-28 shrink-0 text-ink3">{about}</dt>
              <dd className="min-w-0 whitespace-pre-line break-words">{said}</dd>
            </div>
          ))}
        </dl>
      )}
      <Field
        label={say("What else to remember")}
        about={say(
          "It stays in Remember, and no AI reads it. To change what stands above, pick them again.",
        )}
      >
        {(field) => (
          <TextBox
            {...field}
            rows={3}
            value={note}
            maxLength={NOTE_MOST}
            onChange={(event) => setNote(event.target.value)}
          />
        )}
      </Field>
    </FormDialog>
  );
}
