// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The small window that asks how the day was, at the time the person set: the whole page of its window
// (`?window=mood`, `mood_reminder.rs`), which main.tsx mounts instead of the app. One press on a face is enough. What
// else there is to say about the day is the Moods tab's.
//
// Like the pill's, this window calls PM's own commands and nothing else (capabilities/mood.json), and all of it but
// the buttons moves it.

import { useEffect } from "react";

import { MoodFace } from "./components/moods/MoodFace";
import { MoodFaces } from "./components/moods/MoodFaces";
import { Button, ErrorBoundary, IconButton } from "./components/ui";
import { say } from "./kit/lib/words";
import { closeMoodQuestion, showInMainWindow } from "./lib/ipc";
import { howWas, useMoodQuestion } from "./lib/moodQuestion";
import { useRegionLocale } from "./kit/lib/region";
import { ThemeProvider } from "./theme";

/** How long it says that the mood is kept. */
const THANKS = 12_000;

const close = (later = false) => void closeMoodQuestion(later).catch(() => {});

export function MoodRoot() {
  useRegionLocale();
  return (
    <ThemeProvider>
      <ErrorBoundary what={say("Moods")}>
        <MoodAsk />
      </ErrorBoundary>
    </ThemeProvider>
  );
}

function MoodAsk() {
  const { question, answered, error, answer } = useMoodQuestion();
  // The day has a mood by now, from the Moods tab or an import, or PM was locked.
  const nothing = question === null && answered === null;
  useEffect(() => {
    if (nothing) close();
  }, [nothing]);
  useEffect(() => {
    if (!answered) return;
    const timer = window.setTimeout(close, THANKS);
    return () => window.clearTimeout(timer);
  }, [answered]);
  return (
    <div
      data-tauri-drag-region="deep"
      // The browser's menu (Back, Reload) has no business here.
      onContextMenu={(e) => e.preventDefault()}
      className="flex h-full cursor-default select-none flex-col gap-3 overflow-hidden border border-border2 bg-panel px-4 pb-3 pt-2.5 text-ink"
    >
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-sm font-medium">
          {answered ? say("Kept.") : question && howWas(question.day)}
        </h1>
        <IconButton label={say("Close. PM asks again tomorrow")} onClick={() => close()}>
          <span aria-hidden className="text-sm leading-none">
            ✕
          </span>
        </IconButton>
      </div>
      {answered ? (
        <div role="status" className="flex min-h-0 flex-1 items-center gap-3">
          <MoodFace mood={answered.step} className="size-10" />
          <span className="min-w-0 truncate text-sm">{answered.word}</span>
        </div>
      ) : (
        question && (
          <div className="min-h-0 flex-1">
            <MoodFaces words={question.words} picked={null} onPick={answer} />
          </div>
        )
      )}
      <div className="flex items-center justify-between gap-2">
        {error !== null ? (
          <p role="alert" className="line-clamp-2 text-xs text-st-due">
            {error}
          </p>
        ) : answered ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void showInMainWindow({ view: "moods" }).catch(() => {});
              close();
            }}
          >
            {say("Add what you did")}
          </Button>
        ) : (
          <Button variant="tertiary" size="sm" className="-ml-2" onClick={() => close(true)}>
            {say("Ask me in an hour")}
          </Button>
        )}
      </div>
    </div>
  );
}
