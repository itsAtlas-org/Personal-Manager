// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's switches (#1441) and its choice about small changes (#1445), first on its page. This is the one place that says what the
// assistant reads and where that may go, contacts included, so the words beside the switches are the
// notice Atlas asked for (29-12-2026) and stay on screen, on or off.

import { useFocusReplies, writeFocusReplies, type FocusReplies } from "../../lib/focusPrefs";
import type { AssistantSwitches as Switches } from "../../lib/types";
import { Explain, SegmentedControl, SettingRow, Toggle } from "../ui";
import { say } from "../../kit/lib/words";

const SMALL: { value: "ask" | "at_once"; label: string }[] = [
  { value: "ask", label: say("Ask first") },
  { value: "at_once", label: say("Just do it") },
];

const REPLIES: { value: FocusReplies; label: string }[] = [
  { value: "one", label: say("One at a time") },
  { value: "texting", label: say("Like texting") },
];

interface AssistantSwitchesProps {
  /** What PM last said; null until it has answered. */
  switches: Switches | null;
  busy: boolean;
  onAssistant: (on: boolean) => void;
  onContacts: (on: boolean) => void;
  onSmall: (atOnce: boolean) => void;
}

export function AssistantSwitches({
  switches,
  busy,
  onAssistant,
  onContacts,
  onSmall,
}: AssistantSwitchesProps) {
  const replies = useFocusReplies();
  const waiting = busy || switches === null;
  return (
    <div className="mt-3 grid gap-5" data-help="assistant-switches">
      <SettingRow
        label={say("Assistant")}
        spacing="none"
        emphasis="strong"
        description={
          <span className="text-sm text-ink2">
            {say(
              "Reads everything in PM, your contacts too, to give to the AI model you chose, which may be in the cloud. Nothing is sent until you press Plan my day, which it then does every day by itself, or type a question in Focus, or an app you allowed to asks it.",
            )}
          </span>
        }
        explain={
          <Explain title={say("What does the assistant read?")}>
            <p>
              {say(
                "Your calendar, tasks, projects, milestones, summaries of recent chats, summaries of documents, contacts, Pinboard notes, what other mods have saved, and what PM has learned about how you like things. For a question in Focus it also searches your files and past chats, and takes the parts that fit.",
              )}
            </p>
            <p>
              {say(
                "It plans your day and answers you from this, and shows you here exactly what it reads for the plan. It never looks on the web, and it changes nothing by itself. The switch is for this computer only.",
              )}
            </p>
          </Explain>
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={switches?.on ?? false}
            disabled={waiting}
            onChange={onAssistant}
          />
        )}
      </SettingRow>
      <SettingRow
        label={say("Let the assistant read contacts")}
        spacing="none"
        emphasis="strong"
        description={
          <span className="text-sm text-ink2">
            {say("With their phone numbers, addresses, birthdays and your notes.")}
          </span>
        }
        explain={
          <Explain title={say("Whose details does it read?")}>
            <p>
              {say(
                "Those who matter now: guests of your next events, people with a birthday soon, people you met lately, and people on a project that is going on. The others are only counted.",
              )}
            </p>
            <p>{say("Mods and connected apps get nothing from this.")}</p>
          </Explain>
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={(switches?.on && switches.contacts) ?? false}
            disabled={waiting || !switches.on}
            onChange={onContacts}
          />
        )}
      </SettingRow>
      <SettingRow
        label={say("Small changes you ask for")}
        spacing="none"
        emphasis="strong"
        description={
          <span className="text-sm text-ink2">
            {say("One task added, moved, changed or ticked off, in your own words.")}
          </span>
        }
        explain={
          <Explain title={say("When does it ask first?")}>
            <p>
              {say(
                "Always, for anything it thought of itself, for more than one thing at once, and for deleting, milestones and reminders. Also when the words come from somewhere else, such as an answer or a document.",
              )}
            </p>
            <p>{say("Whatever it changes is listed below, and you can undo it at any time.")}</p>
          </Explain>
        }
      >
        {(a11y) => (
          <SegmentedControl
            {...a11y}
            className="shrink-0 whitespace-nowrap"
            options={SMALL}
            value={switches?.small === "at_once" ? "at_once" : "ask"}
            disabled={waiting || !switches.on}
            onChange={(next) => onSmall(next === "at_once")}
          />
        )}
      </SettingRow>
      <SettingRow
        label={say("Answers in Focus")}
        spacing="none"
        emphasis="strong"
        description={
          <span className="text-sm text-ink2">
            {say("One at a time under the box, or all of them above it, like messages.")}
          </span>
        }
      >
        {(a11y) => (
          <SegmentedControl
            {...a11y}
            className="shrink-0 whitespace-nowrap"
            options={REPLIES}
            value={replies}
            disabled={waiting || !switches.on}
            onChange={writeFocusReplies}
          />
        )}
      </SettingRow>
    </div>
  );
}
