// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { WebChoice } from "../lib/types";
import { ComposerToggle } from "./ComposerToggle";
import { say } from "../kit/lib/words";

export const WEB_TITLE_OFF = say(
  "Search the web for this message. What you type in it goes to Brave with your key.",
);
export const WEB_TITLE_ON = say(
  "PM will search the web for this message: what you type in it goes to Brave with your key. Then this turns off again. Click to turn it off now.",
);

/** Where the person lets PM decide, what the button says, is called and explains in each state. */
const WEB_LET_DECIDE: Record<WebChoice, { label: string; name: string; title: string }> = {
  auto: {
    label: say("Web: auto"),
    name: say("Web: auto. PM decides whether to search"),
    title: say(
      "PM decides whether to search the web for this message. If it does, words from what you typed in this chat go to Brave with your key. Click to search in any case.",
    ),
  },
  on: {
    label: say("Web: on"),
    name: say("Web: on. PM will search for this message"),
    title: say(
      "PM will search the web for this message: what you type in it goes to Brave with your key. Click to have no search.",
    ),
  },
  off: {
    label: say("Web: off"),
    name: say("Web: off. No search for this message"),
    title: say("PM won't search the web for this message. Click to let PM decide again."),
  },
};

const NEXT: Record<WebChoice, WebChoice> = { auto: "on", on: "off", off: "auto" };

/** The composer's Web button: search the web for the message being written, or, where the person lets
 *  PM decide (`decides`), leave it to PM, search, or don't. It belongs to that one message, so the
 *  composer holds its state and lets go of it on sending, and nothing remembers it. */
export function WebToggle({
  value,
  decides,
  onChange,
}: {
  value: WebChoice;
  decides: boolean;
  onChange: (value: WebChoice) => void;
}) {
  const on = value === "on";
  if (!decides) {
    return (
      <ComposerToggle
        on={on}
        label={say("Web")}
        title={on ? WEB_TITLE_ON : WEB_TITLE_OFF}
        helpId="chat-web-toggle"
        onClick={() => onChange(on ? "off" : "on")}
      />
    );
  }
  const { label, name, title } = WEB_LET_DECIDE[value];
  return (
    <ComposerToggle
      on={on}
      label={label}
      name={name}
      title={title}
      helpId="chat-web-toggle"
      onClick={() => onChange(NEXT[value])}
    />
  );
}
