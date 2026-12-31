// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A window's first lines: which language PM is in, then everything else. Nothing that holds a text may be
// imported here, because a text at the top of a module is made when the module is loaded
// (src/kit/lib/words.ts); so this imports the words and the way to ask for them, and `main.tsx` last.

import { appLanguageAtStart } from "./lib/ipc";
import { setMoreLanguages } from "./lib/moreLanguages";
import { setWords } from "./kit/lib/words";
import { setSaid } from "./lib/said";
import { loadSaid, loadWords } from "./locales";

async function start() {
  try {
    const { language, testing } = await appLanguageAtStart();
    setMoreLanguages(testing);
    document.documentElement.lang = language;
    const [words, saidWords] = await Promise.all([loadWords(language), loadSaid(language)]);
    setWords(language, words);
    setSaid(...saidWords);
  } catch (e) {
    // English, which needs no words: a PM in the wrong language can be used, and one that didn't start can't.
    console.error("language: PM starts in English", e);
  }
  const { followLanguage } = await import("./lib/changeLanguage");
  followLanguage();
  await import("./main");
}

void start();
