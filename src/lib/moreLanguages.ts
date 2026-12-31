// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether the languages other than English can be chosen: "Test more languages" in Settings, Developer. Rust
// keeps it (`app_language.rs`). A window asks before its first text is made (`boot.ts`) and has it from then
// on. No text of PM's here, because `boot.ts` imports this before the words are there.

import { useSyncExternalStore } from "react";

let on = false;
const waiting = new Set<() => void>();

export const moreLanguages = (): boolean => on;

export function setMoreLanguages(next: boolean): void {
  on = next;
  waiting.forEach((tell) => tell());
}

const subscribe = (tell: () => void) => {
  waiting.add(tell);
  return () => void waiting.delete(tell);
};

export const useMoreLanguages = (): boolean => useSyncExternalStore(subscribe, moreLanguages);
