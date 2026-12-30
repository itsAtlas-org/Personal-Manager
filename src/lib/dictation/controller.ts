// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Voice input of PM's own windows (#1268): the kit's dictation, asking Rust by PM's commands.

import { Dictation } from "../../kit/dictation/controller";
import {
  dropDictation,
  retryDictation,
  startDictation,
  stopDictation,
  tidyDictation,
} from "../ipc";

export const dictation = new Dictation({
  start: (on) => startDictation(on),
  retry: (id, on) => retryDictation(id, on),
  stop: (id) => stopDictation(id),
  drop: (id) => dropDictation(id),
  tidy: (id) => tidyDictation(id),
});

// ---- The way to Settings › Voice, from a window that has Settings ------------------------------

let openVoice: (() => void) | null = null;

/** The main window says how its Settings opens on Voice. Returns the way to take that back. */
export function offerVoiceSettings(open: () => void): () => void {
  openVoice = open;
  return () => {
    if (openVoice === open) openVoice = null;
  };
}

export const voiceSettings = (): (() => void) | null => openVoice;
