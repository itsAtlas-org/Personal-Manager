// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which of five steps each mood in a chosen Daylio export is. The export has only what the person calls their
// moods, so PM asks, once: later files show one line, with a way to put it right.

import { useState } from "react";

import { say, sayCount } from "../kit/lib/words";
import { formatNumber } from "../lib/format";
import type { MoodName } from "../lib/types";
import { Button, Select } from "./ui";

/** The person's answers so far, by the mood's name. */
export type MoodAnswers = Readonly<Record<string, number>>;

/** What a mood counts as right now, or null when nobody has said. */
export const moodStep = (mood: MoodName, answers: MoodAnswers): number | null =>
  answers[mood.name] ?? mood.step;

const words = (step: number): string =>
  [say("5, the best"), say("4, good"), say("3, in between"), say("2, low"), say("1, the lowest")][
    5 - step
  ];

export function MoodSteps({
  moods,
  answers,
  disabled,
  onAnswer,
}: {
  moods: readonly MoodName[];
  answers: MoodAnswers;
  disabled: boolean;
  onAnswer: (name: string, step: number) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!open && moods.every((m) => m.said))
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <p className="text-xs text-ink3">{say("PM remembers which step each mood is.")}</p>
        <Button variant="tertiary" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
          {say("Change")}
        </Button>
      </div>
    );
  return (
    <fieldset className="mt-3" disabled={disabled}>
      <legend className="text-sm text-ink">{say("Which step is each mood?")}</legend>
      <p className="text-xs text-ink3">
        {say(
          "Daylio sorts moods into five steps, but its file has only their names. PM asks this once and remembers it.",
        )}
      </p>
      <ul className="mt-2 space-y-2">
        {moods.map((mood) => (
          <li key={mood.name}>
            <label className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words text-sm text-ink">
                {mood.name}{" "}
                <span className="text-xs text-ink3">
                  {sayCount(mood.entries, "{n} entry", "{n} entries", {
                    n: formatNumber(mood.entries),
                  })}
                </span>
              </span>
              <Select
                value={moodStep(mood, answers) ?? ""}
                onChange={(e) => onAnswer(mood.name, Number(e.target.value))}
              >
                <option value="" disabled>
                  {say("Choose a step")}
                </option>
                {[5, 4, 3, 2, 1].map((step) => (
                  <option key={step} value={step}>
                    {words(step)}
                  </option>
                ))}
              </Select>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
