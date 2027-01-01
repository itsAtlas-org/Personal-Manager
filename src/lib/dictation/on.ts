// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether the two mods that switch PM's microphone on run (Rust `mods/voice.rs`): Voice, for the text
// boxes and for talking with the assistant where that is on, and Meetings, for the recorder. Each is asked
// once for all who show something for it, and again whenever a mod comes, goes or is paused.

import { useSyncExternalStore } from "react";

import { meetingsOn, onModsChanged, onVoiceInputChanged, talkOn, voiceInputOn } from "../ipc";

function followed(answer: () => Promise<boolean>): () => boolean {
  let on = false;
  let watching = false;
  const listeners = new Set<() => void>();

  const ask = () => {
    void answer()
      // There is no answer before the vault is open: off, until its mods are there and this asks again.
      .catch(() => false)
      .then((now) => {
        if (now === on) return;
        on = now;
        listeners.forEach((l) => l());
      });
  };
  const watch = () => {
    if (!watching) {
      watching = true;
      void onVoiceInputChanged(ask).catch(() => {});
      void onModsChanged(ask).catch(() => {});
    }
    ask();
  };
  const subscribe = (l: () => void) => {
    if (listeners.size === 0) watch();
    listeners.add(l);
    return () => listeners.delete(l);
  };
  return () => useSyncExternalStore(subscribe, () => on);
}

export const useVoiceInputOn = followed(() => voiceInputOn());
export const useTalkOn = followed(() => talkOn());
export const useMeetingsOn = followed(() => meetingsOn());
