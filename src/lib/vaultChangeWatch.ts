// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Fills `vaultChange`: listens for what Rust says about a change of the vault, and asks once at the start,
// because a window that is reloaded in the middle of one missed the event that began it.

import { onVaultChange, vaultChangeStatus } from "./ipc";
import { isChanging, setVaultChange, type VaultChange } from "./vaultChange";

/** How often a covered window asks whether it is over. The event says so too, but a window that missed it
 *  would stay covered for good. */
export const ASK_AGAIN_MS = 2000;

/** Call once, before the window sends anything. */
export function watchVaultChange(): void {
  let heard = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const now = (status: VaultChange) => {
    setVaultChange(status);
    if (isChanging(status)) {
      timer ??= setInterval(() => void ask(), ASK_AGAIN_MS);
    } else if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  const ask = async () => {
    const before = heard;
    // A question that fails must not leave the window waiting: PM's own answers are what it is for.
    const status = await vaultChangeStatus().catch(() => "still" as const);
    // Anything heard since is newer than the answer.
    if (heard === before) now(status);
  };

  setVaultChange("asking");
  void onVaultChange((status) => {
    heard += 1;
    now(status);
  }).catch(() => {});
  void ask();
}
