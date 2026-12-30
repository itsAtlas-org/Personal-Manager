// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether voice input is on in this window: the Voice mod runs (Rust `mods/voice.rs`). Asked once for all
// who show something for it, and again whenever a mod comes, goes or is paused.

import { useSyncExternalStore } from "react";

import { onModsChanged, onVoiceInputChanged, voiceInputOn } from "../ipc";

let on = false;
let watching = false;
const listeners = new Set<() => void>();

function ask(): void {
  void voiceInputOn()
    // There is no answer before the vault is open: off, until its mods are there and this asks again.
    .catch(() => false)
    .then((now) => {
      if (now === on) return;
      on = now;
      listeners.forEach((l) => l());
    });
}

function watch(): void {
  if (!watching) {
    watching = true;
    void onVoiceInputChanged(ask).catch(() => {});
    void onModsChanged(ask).catch(() => {});
  }
  ask();
}

export function useVoiceInputOn(): boolean {
  return useSyncExternalStore(
    (l) => {
      if (listeners.size === 0) watch();
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => on,
  );
}
