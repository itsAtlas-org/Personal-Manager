// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AppLanguage } from "../../kit/lib/words";
import type { LanguageOptions } from "../../lib/types";

/** The search language setup starts with. Somebody who reads PM in German most likely writes in German too,
 *  and the English model hardly finds that by meaning, so Multilingual is chosen for them to change. A library
 *  that holds something already keeps what it has: another model would mean reading all of it again. */
export function suggestedSearch(search: LanguageOptions, language: AppLanguage): string {
  const multilingual = search.options.find((o) => o.multilingual);
  return language !== "en" && !search.has_documents && multilingual
    ? multilingual.id
    : search.selected;
}
