// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The daily question how the day was (`mood_reminder.rs`), for its small window and the line on Focus: which day
// it is about, read again when a mood is entered anywhere, and its answer.

import { useCallback, useEffect, useState } from "react";

import { say } from "../kit/lib/words";
import { dayKey, parseLocal } from "./calendar-layout";
import { localFormat } from "./format";
import { answerMoodQuestion, moodQuestion, onHealthChanged } from "./ipc";
import { keepSame } from "./keepSame";
import { subscribeUntilCleanup } from "./subscribe";
import type { MoodQuestion } from "./types";

/** How often Focus looks whether it is time. The engine knows the clock. */
const LOOK = 60_000;

export interface AskedMood {
  /** Undefined until it was read, null when there is nothing to ask. */
  question: MoodQuestion | null | undefined;
  /** The step that was pressed here, and its word. */
  answered: { step: number; word: string } | null;
  error: string | null;
  answer: (step: number) => void;
}

export function useMoodQuestion(): AskedMood {
  const [question, setQuestion] = useState<AskedMood["question"]>();
  const [answered, setAnswered] = useState<AskedMood["answered"]>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const read = () =>
      void moodQuestion().then(
        (now) => alive && setQuestion((was) => keepSame(was, now)),
        // Locked, or somebody else's vault: nothing to ask.
        () => alive && setQuestion(null),
      );
    read();
    const timer = window.setInterval(read, LOOK);
    const stop = subscribeUntilCleanup(() => onHealthChanged(read));
    return () => {
      alive = false;
      window.clearInterval(timer);
      stop();
    };
  }, []);
  const answer = useCallback(
    (step: number) => {
      if (!question) return;
      setError(null);
      answerMoodQuestion(question.day, step).then(
        () => setAnswered({ step, word: question.words[step - 1] }),
        (e) => setError(String(e)),
      );
    },
    [question],
  );
  return { question, answered, error, answer };
}

const weekday = localFormat({ weekday: "long" });

/** "How was today?", or the day by its name when it has ended. */
export function howWas(day: string): string {
  const date = parseLocal(day, true);
  if (date === null || day === dayKey(new Date())) return say("How was today?");
  return say("How was {day}?", { day: weekday(date) });
}

// On this computer: the day Focus was told not to ask about any more.
const PUT_AWAY = "pm.moods.focusPutAway";

export function readFocusAway(): string | null {
  try {
    return localStorage.getItem(PUT_AWAY);
  } catch {
    return null;
  }
}

export function putFocusAway(day: string): void {
  try {
    localStorage.setItem(PUT_AWAY, day);
  } catch {
    // Best-effort: it is there again after the next start, until the day has a mood or noon comes.
  }
}
