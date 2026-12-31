// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's texts in the other languages: one folder each, a file for each part of PM, the English text to the
// translated one. `just words` holds them to the texts in the code. How to add or correct one is in README.md
// here.

import type { AppLanguage, Catalogue } from "../kit/lib/words";

type File = Promise<{ default: Catalogue }>;

// `app.json` is PM's page, `kit.json` what it shares with its mods. What Rust says itself is in `system.json`,
// which src-tauri/src/app_language.rs reads.
const FILES: Record<Exclude<AppLanguage, "en">, () => File[]> = {
  de: () => [import("./de/app.json"), import("./de/kit.json")],
  hi: () => [import("./hi/app.json"), import("./hi/kit.json")],
  "zh-Hans": () => [import("./zh-Hans/app.json"), import("./zh-Hans/kit.json")],
};

/** Every text of a language. Only its own files are loaded, and none for English. */
export async function loadWords(language: AppLanguage): Promise<Catalogue> {
  if (language === "en") return {};
  const files = await Promise.all(FILES[language]());
  return Object.assign({}, ...files.map((f) => f.default)) as Catalogue;
}
