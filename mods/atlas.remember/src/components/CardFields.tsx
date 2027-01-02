// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The boxes a card is written in, by its shape. The form for one card and the Flashcards page have the same.

import { useRef, useState } from "react";
import { Button } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import { gapNumbers, hide } from "../recall/gaps";
import { BACK_MOST, FRONT_MOST, HOOK_MOST, PLACE_MOST } from "../recall/stored";
import type { Written } from "../recall/write";
import { Choice } from "./Choice";
import { Field } from "./Field";
import { PictureField } from "./PictureField";
import { TextBox } from "./TextBox";

interface Fields {
  written: Written;
  onChange: (written: Written) => void;
  /** Somebody tried to save it: what is missing is said. */
  tried: boolean;
}

function GapField({ written, onChange, tried }: Fields) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [hint, setHint] = useState<string | null>(null);
  const none = gapNumbers(written.text).length === 0;
  const hideChosen = () => {
    const on = box.current;
    if (on === null) return;
    const text = hide(written.text, on.selectionStart, on.selectionEnd);
    setHint(text === null ? say("Select the words to hide in the sentence first.") : null);
    if (text !== null) onChange({ ...written, text });
    on.focus();
  };
  return (
    <div className="space-y-2">
      <Field
        label={say("Sentence")}
        about={say(
          "Hidden words stand in double brackets. A hint goes behind a bar: [[oxygen | a gas]].",
        )}
        fault={hint ?? (tried && none ? say("Write a sentence and hide a word in it.") : null)}
      >
        {(field) => (
          <TextBox
            {...field}
            ref={box}
            rows={3}
            value={written.text}
            maxLength={BACK_MOST}
            onChange={(event) => onChange({ ...written, text: event.target.value })}
          />
        )}
      </Field>
      <Button type="button" size="sm" onClick={hideChosen}>
        {say("Hide the selected words")}
      </Button>
    </div>
  );
}

export function CardFields({ written, onChange, tried }: Fields) {
  const put = (some: Partial<Written>) => onChange({ ...written, ...some });
  const { shape, front, back, frontPicture, backPicture } = written;
  const hasBack = back.trim() !== "" || backPicture !== null;
  return (
    <>
      {shape === "gap" && <GapField written={written} onChange={onChange} tried={tried} />}
      {shape !== "gap" && (
        <Field
          label={shape === "steps" ? say("What is it a list of?") : say("Question, word or point")}
          fault={
            tried && front.trim() === "" && (shape === "steps" || frontPicture === null)
              ? say("Write what to ask you.")
              : null
          }
        >
          {(field) => (
            <TextBox
              {...field}
              rows={shape === "steps" ? 1 : 2}
              value={front}
              maxLength={FRONT_MOST}
              autoComplete="off"
              onChange={(event) => put({ front: event.target.value })}
            />
          )}
        </Field>
      )}
      {shape !== "steps" && (
        <PictureField
          add={shape === "gap" ? say("Add a picture") : say("Add a picture to the question")}
          about={say("The picture of the question")}
          id={frontPicture}
          onChange={(id) => put({ frontPicture: id })}
        />
      )}
      {shape === "steps" && (
        <Field
          label={say("The steps, one on each line")}
          about={say("You are asked for them one after the other.")}
          fault={
            tried && written.steps.trim().split("\n").length < 2
              ? say("Write two steps or more.")
              : null
          }
        >
          {(field) => (
            <TextBox
              {...field}
              rows={5}
              value={written.steps}
              onChange={(event) => put({ steps: event.target.value })}
            />
          )}
        </Field>
      )}
      {shape === "point" && (
        <>
          <Field
            label={say("Answer")}
            about={say("Leave it empty for a point of a talk. You are then asked what comes when.")}
          >
            {(field) => (
              <TextBox
                {...field}
                rows={3}
                value={back}
                maxLength={BACK_MOST}
                onChange={(event) => put({ back: event.target.value })}
              />
            )}
          </Field>
          <PictureField
            add={say("Add a picture to the answer")}
            about={say("The picture of the answer")}
            id={backPicture}
            onChange={(id) => put({ backPicture: id })}
          />
          {hasBack && (
            <Choice
              kind="checkbox"
              checked={written.both}
              title={say("Ask it the other way round too")}
              about={say(
                "You see the answer and say what it belongs to. Good for words of a language.",
              )}
              onChange={(event) => put({ both: event.target.checked })}
            />
          )}
          {written.place !== "" && (
            <Field label={say("Its place on the memory walk")}>
              {(field) => (
                <TextBox
                  {...field}
                  rows={1}
                  value={written.place}
                  maxLength={PLACE_MOST}
                  onChange={(event) => put({ place: event.target.value })}
                />
              )}
            </Field>
          )}
        </>
      )}
      <Field
        label={say("What helps it stick?")}
        about={say("A reason, an example or a silly picture in words. You see it with the answer.")}
      >
        {(field) => (
          <TextBox
            {...field}
            rows={2}
            value={written.hook}
            maxLength={HOOK_MOST}
            onChange={(event) => put({ hook: event.target.value })}
          />
        )}
      </Field>
    </>
  );
}
