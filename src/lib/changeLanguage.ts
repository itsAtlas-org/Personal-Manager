// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Changing the language PM is shown in. Every window loads its page again, because a text can be made once,
// when its module is loaded (src/kit/lib/words.ts); so this remembers where the person was, for App to open
// again, and asks first about text that isn't saved.

import type { AppLanguage } from "../kit/lib/words";
import { beforeLosingText } from "./docEditor/shown";
import { onAppLanguageChanged, setAppLanguage } from "./ipc";

/** Where a change of language can be made. The first setup needs no way back: it is open until it is done. */
export type LanguagePlace = "settings" | "setup-again" | "first-setup";

const KEPT = "pm:language-from";

export function changeLanguage(
  language: AppLanguage,
  from: LanguagePlace,
  failed: (why: string) => void,
): void {
  beforeLosingText("restart", () => {
    sessionStorage.setItem(KEPT, from);
    setAppLanguage(language).catch((e) => {
      sessionStorage.removeItem(KEPT);
      failed(String(e));
    });
  });
}

/** Load this window's page again when the language changes, in whichever window that was. `changeLanguage` asked
 *  about text that isn't saved before; only the window it was changed in can hold any. */
export function followLanguage(): void {
  void onAppLanguageChanged(() => window.location.reload()).catch(() => {});
}

/** Where the language was changed just before this page loaded, once. */
export function takeLanguagePlace(): LanguagePlace | null {
  const from = sessionStorage.getItem(KEPT);
  sessionStorage.removeItem(KEPT);
  return from as LanguagePlace | null;
}
