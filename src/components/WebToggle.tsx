// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ComposerToggle } from "./ComposerToggle";

export const WEB_TITLE_OFF =
  "Search the web for this message. What you type in it goes to Brave with your key.";
export const WEB_TITLE_ON =
  "PM will search the web for this message: what you type in it goes to Brave with your key. Then this turns off again. Click to turn it off now.";

/** The composer's Web button: search the web for the message being written. It belongs to that one
 *  message, so the composer holds its state and lets go of it on sending, and nothing remembers it. */
export function WebToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <ComposerToggle
      on={on}
      label="Web"
      title={on ? WEB_TITLE_ON : WEB_TITLE_OFF}
      helpId="chat-web-toggle"
      onClick={() => onChange(!on)}
    />
  );
}
