// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The microphone on PM's own text boxes (#1268). Mounted once per window, in main.tsx, and there only while
// the Voice mod runs. A mod's page is a frame of its own, so its boxes never get this one: a mod that may
// have words mounts the kit's `ModDictation` in its page.

import { DictationHost as Host } from "../kit/dictation/DictationHost";
import { dictation, voiceSettings } from "../lib/dictation/controller";
import { useVoiceInputOn } from "../lib/dictation/on";

export function DictationHost() {
  return useVoiceInputOn() ? <Host dictation={dictation} settings={voiceSettings} /> : null;
}
