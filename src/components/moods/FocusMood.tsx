// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The daily question on top of Focus, for who missed its window: from the time that was set on, and the next
// morning about the day before. Only while the reminder is on (`mood_reminder.rs`).

import { useState } from "react";

import { howWas, putFocusAway, readFocusAway, useMoodQuestion } from "../../lib/moodQuestion";
import { say } from "../../kit/lib/words";
import { Button } from "../ui";
import { MoodFace } from "./MoodFace";
import { MoodFaces } from "./MoodFaces";

export function FocusMood({ onOpenMoods }: { onOpenMoods: () => void }) {
  const { question, answered, error, answer } = useMoodQuestion();
  const [away, setAway] = useState(readFocusAway);
  const [thanked, setThanked] = useState(false);
  if (answered) {
    if (thanked) return null;
    return (
      <div
        role="status"
        className="mx-6 mb-3 flex flex-wrap items-center gap-3 rounded-[var(--radius)] border border-border px-4 py-2 text-sm"
      >
        <MoodFace mood={answered.step} className="size-7" />
        <span className="min-w-0 break-words">{answered.word}</span>
        <Button variant="secondary" size="sm" onClick={onOpenMoods}>
          {say("Add what you did")}
        </Button>
        <Button variant="tertiary" size="sm" className="ml-auto" onClick={() => setThanked(true)}>
          {say("Done")}
        </Button>
      </div>
    );
  }
  if (!question || question.day === away) return null;
  const { day, words } = question;
  return (
    <section
      aria-label={howWas(day)}
      data-help="mood-pick"
      className="mx-6 mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-[var(--radius)] border border-border px-4 py-2.5"
    >
      <h2 className="text-sm font-medium text-ink">{howWas(day)}</h2>
      <div className="min-w-72 flex-1">
        <MoodFaces compact words={words} picked={null} onPick={answer} />
      </div>
      <Button
        variant="tertiary"
        size="sm"
        onClick={() => {
          putFocusAway(day);
          setAway(day);
        }}
      >
        {say("Not now")}
      </Button>
      {error !== null && (
        <p role="alert" className="w-full text-xs text-st-due">
          {error}
        </p>
      )}
    </section>
  );
}
