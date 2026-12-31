// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";
import type { LocalLlmStatus } from "../lib/types";
import { readShowThinking, writeShowThinking } from "../lib/chatPrefs";
import { ComposerToggle } from "./ComposerToggle";
import { say } from "../kit/lib/words";

export const THINKING_TITLE_OFF = say(
  "Show your model's thinking above each reply. On Ollama this also lets the model think before it answers, so replies take longer — often tens of seconds.",
);
export const THINKING_TITLE_ON = say(
  "Thinking is on: your model's thinking appears above each reply. Click to turn it off — on Ollama, replies come back quicker without it.",
);

/**
 * The chat composer's Thinking button: when on, the next send asks the local model to think and
 * streams that thinking into a fold above the reply. Per-device (lib/chatPrefs), read by the chat at
 * send time — never a backend Setting, and background work never sees it.
 */
export function ThinkingToggle({ status }: { status: LocalLlmStatus | null }) {
  const [on, setOn] = useState(readShowThinking);
  // Follows writes from elsewhere — the other chat surface's button, and General's "Reset General",
  // which runs in the Settings overlay over this still-mounted composer.
  useEffect(() => {
    const onChanged = () => setOn(readShowThinking());
    window.addEventListener("pm:settings-changed", onChanged);
    return () => window.removeEventListener("pm:settings-changed", onChanged);
  }, []);
  // Zero pixels unless chat is really going to a local model: null on cloud and while On battery
  // has moved chat, so a cloud-only user sees nothing. Shown at EVERY depth when eligible: it can
  // make replies a minute slower, and a hidden-but-on control would leave that unexplained.
  if (!status?.chat_local_model) return null;

  return (
    <ComposerToggle
      on={on}
      label={say("Thinking")}
      title={on ? THINKING_TITLE_ON : THINKING_TITLE_OFF}
      helpId="chat-thinking-toggle"
      onClick={() => {
        writeShowThinking(!on);
        // Show what was stored, not what was asked for: the next send reads the stored pref, and
        // a write that failed (storage full or blocked) leaves it off.
        setOn(readShowThinking());
      }}
    />
  );
}
