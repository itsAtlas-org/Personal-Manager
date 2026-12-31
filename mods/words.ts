// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's language in a first-party mod. PM writes it in the address it opens the mod's page with
// (`index.html?lang=de&…`, `FrameOpened::in_language` in src-tauri/src/mods/runtime.rs), so it is there from
// the first line on: a text at the top of a module is made when the module is loaded. That is why each mod's
// `main.tsx` imports its `./locales`, which calls this, before anything of its own.

import {
  isAppLanguage,
  setWords,
  type AppLanguage,
  type Catalogue,
} from "../src/kit/lib/plainWords";

/** A mod's words in every language but English: its own (`src/locales`) and the kit's. */
export type ModWords = Readonly<Record<Exclude<AppLanguage, "en">, Catalogue>>;

/** Take PM's language from the page's address, and the words for it. English when it names none, or one
 *  this mod doesn't have. */
export function speakPmsLanguage(words: ModWords, search: string = window.location.search): void {
  const language = new URLSearchParams(search).get("lang");
  if (!isAppLanguage(language) || language === "en") return;
  setWords(language, words[language]);
  document.documentElement.lang = language;
}
