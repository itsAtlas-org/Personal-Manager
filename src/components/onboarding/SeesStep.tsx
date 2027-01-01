// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's look at what the assistant can see, before the person goes on: a confirmation, not a choice. The
// two that are choices, contacts and mail, say which way they are set.

import { useEffect, useState, type ReactNode } from "react";
import { assistantState, mailOverview } from "../../lib/ipc";
import type { AssistantSwitches } from "../../lib/types";
import { SOURCES, SourceIcon } from "../assistant/sources";
import { SetupIcon } from "./setupIcons";
import { say } from "../../kit/lib/words";

/** What each part is, in a few words, for somebody who has not used PM yet. */
const LINES: Record<string, string> = {
  flags: say("What PM found that may need you"),
  calendar: say("Your events, past and coming"),
  tasks: say("Yours, with their dates"),
  milestones: say("The dates your projects have"),
  projects: say("What each is, and how it stands"),
  chats: say("Short summaries, not every word"),
  documents: say("Short summaries of your files"),
  work: say("What you did in apps you connect"),
  people: say("Names, details and your notes"),
  pinboard: say("Notes on the board"),
  mods: say("What mods you add bring in"),
  preferences: say("How you asked PM to be"),
};

function Seen({
  icon,
  name,
  line,
  not = false,
}: {
  icon: ReactNode;
  name: string;
  line: string;
  not?: boolean;
}) {
  return (
    <li data-not={not || undefined}>
      <span className="setup-sees-icon">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{name}</span>
        <span className="block text-xs text-ink3">{line}</span>
      </span>
      <span aria-hidden className="text-accent-text">
        {not ? "–" : "✓"}
      </span>
    </li>
  );
}

export function SeesStep() {
  const [switches, setSwitches] = useState<AssistantSwitches | null>(null);
  // Mail is let in one account at a time, in the Mail tab.
  const [mail, setMail] = useState(false);
  useEffect(() => {
    let here = true;
    mailOverview()
      .then((all) => here && setMail((all ?? []).some((a) => a.assistant === true)))
      .catch(() => {});
    assistantState()
      .then((now) => here && setSwitches(now))
      .catch(() => {});
    return () => {
      here = false;
    };
  }, []);
  const off = switches?.on === false;
  return (
    <div className="space-y-4">
      <ul className="setup-sees">
        {Object.entries(SOURCES).map(([kind, { label, d }]) =>
          kind === "people" && switches?.contacts === false ? (
            <Seen
              key={kind}
              icon={<SourceIcon d={d} />}
              name={label}
              line={say("Not included: you left contacts out")}
              not
            />
          ) : (
            <Seen key={kind} icon={<SourceIcon d={d} />} name={label} line={LINES[kind]} />
          ),
        )}
        <Seen
          icon={<SetupIcon name="mail" className="h-4 w-4 shrink-0" />}
          name={say("Mail")}
          line={
            mail
              ? say("Of the accounts you let it read")
              : say("None, until you allow an account in Mail")
          }
          not={!mail}
        />
      </ul>
      <p className="text-sm text-ink2">
        {off
          ? say(
              "The assistant is off, so it sees nothing now. This is what it reads once it is on.",
            )
          : switches?.small === "at_once"
            ? say(
                "It never sees the web while it reads this. A small change you ask for is made at once, as you chose.",
              )
            : say(
                "It never sees the web while it reads this, and it asks before it changes anything.",
              )}
      </p>
    </div>
  );
}
