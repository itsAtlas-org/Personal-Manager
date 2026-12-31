// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's texts in the other languages: one folder each, a file for each part of PM, the English text to the
// translated one. `just words` holds them to the texts in the code. How to add or correct one is in README.md
// here.

import type { AppLanguage, Catalogue } from "../kit/lib/words";

type File = Promise<{ default: Catalogue }>;

// `app.json` is PM's page, `src/kit/locales` what it shares with its mods. What Rust says itself is in `system.json`,
// which src-tauri/src/app_language.rs reads; what it answers the page with in `errors.json`, which ../lib/said.ts does.
const FILES: Record<Exclude<AppLanguage, "en">, () => File[]> = {
  de: () => [import("./de/app.json"), import("../kit/locales/de.json")],
  hi: () => [import("./hi/app.json"), import("../kit/locales/hi.json")],
  "zh-Hans": () => [import("./zh-Hans/app.json"), import("../kit/locales/zh-Hans.json")],
};

// What Rust answers PM's page with. A mod gets it from PM already translated.
// The second file has what Atlas's mods say of themselves before they are open: their names and their help.
const SAID: Record<Exclude<AppLanguage, "en">, () => File[]> = {
  de: () => [import("./de/errors.json"), import("./de/mods.json")],
  hi: () => [import("./hi/errors.json"), import("./hi/mods.json")],
  "zh-Hans": () => [import("./zh-Hans/errors.json"), import("./zh-Hans/mods.json")],
};

/** What `setSaid` wants: Rust's words, and the mods'. */
export async function loadSaid(language: AppLanguage): Promise<[Catalogue, Catalogue]> {
  if (language === "en") return [{}, {}];
  const [rusts, mods] = await Promise.all(SAID[language]());
  return [rusts?.default ?? {}, mods?.default ?? {}];
}

/** Every text of a language. Only its own files are loaded, and none for English. */
export async function loadWords(language: AppLanguage): Promise<Catalogue> {
  if (language === "en") return {};
  const files = await Promise.all(FILES[language]());
  return Object.assign({}, ...files.map((f) => f.default)) as Catalogue;
}
