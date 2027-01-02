// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The form for a set: what it is called, and the day it is for, if there is one.

import { useState } from "react";
import { Input } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import { tidyLine } from "../recall/line";
import type { DeckDraft } from "../recall/store";
import { PER_DAY, PER_DAY_MOST, TITLE_MOST } from "../recall/stored";
import type { Coming, Deck } from "../recall/types";
import { Choice } from "./Choice";
import { DayField, type Chosen } from "./DayField";
import { Field } from "./Field";
import { FormDialog } from "./FormDialog";

export function DeckDialog({
  deck,
  coming,
  onSave,
  onClose,
}: {
  /** The one being changed, or null for a new one. */
  deck: Deck | null;
  coming: readonly Coming[] | null;
  onSave: (draft: DeckDraft) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(deck?.title ?? "");
  const [{ when, link }, setChosen] = useState<Chosen>({
    when: deck?.when ?? null,
    link: deck?.link ?? null,
  });
  const [keep, setKeep] = useState(deck?.keep ?? false);
  const [perDay, setPerDay] = useState(String(deck?.perDay ?? PER_DAY));
  const [tried, setTried] = useState(false);
  const name = tidyLine(title, TITLE_MOST);
  const most = Number(perDay);
  const noMost = !Number.isInteger(most) || most < 1 || most > PER_DAY_MOST;
  const noDay = when !== null && when.start === "";

  return (
    <FormDialog
      title={deck === null ? say("New set") : say("Change the set")}
      save={deck === null ? say("Make it") : say("Save")}
      onClose={onClose}
      onSave={() => {
        setTried(true);
        if (name === "" || noDay || noMost) return;
        onSave({ title: name, when, link, keep, perDay: most });
      }}
    >
      <Field
        label={say("What is it for?")}
        fault={tried && name === "" ? say("Give it a name.") : null}
      >
        {(field) => (
          <Input
            {...field}
            value={title}
            maxLength={TITLE_MOST}
            autoComplete="off"
            placeholder={say("Biology test")}
            onChange={(event) => setTitle(event.target.value)}
          />
        )}
      </Field>
      <DayField
        label={say("When do you need it?")}
        none={say("For good, with no day")}
        chosen={{ when, link }}
        coming={coming}
        fault={tried && noDay ? say("Type a date, such as 14-02-2027.") : null}
        onChange={setChosen}
        onEvent={(event) => {
          if (title.trim() === "") setTitle(event.title);
        }}
      />
      {when !== null && (
        <Choice
          kind="checkbox"
          checked={keep}
          title={say("Keep asking after that day")}
          about={say("Otherwise it stops by itself, and you can still look at it.")}
          onChange={(event) => setKeep(event.target.checked)}
        />
      )}
      <Field
        label={say("New questions a day, at most")}
        about={say(
          "The rest wait for the next days. With a day to be ready for, more come if they have to.",
        )}
        fault={
          tried && noMost ? say("Type a number from 1 to {most}.", { most: PER_DAY_MOST }) : null
        }
      >
        {(field) => (
          <Input
            {...field}
            type="number"
            min={1}
            max={PER_DAY_MOST}
            value={perDay}
            onChange={(event) => setPerDay(event.target.value)}
          />
        )}
      </Field>
    </FormDialog>
  );
}
