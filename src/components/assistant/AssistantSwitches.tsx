// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's switches (#1441) and its choice about small changes (#1445), at the top of its tab. This is the one place that says what the
// assistant reads and where that may go, contacts included, so the words beside the switches are the
// notice Atlas asked for (29-12-2026) and stay on screen, on or off.

import { useFocusReplies, writeFocusReplies, type FocusReplies } from "../../lib/focusPrefs";
import type { AssistantSwitches as Switches } from "../../lib/types";
import { Card, Explain, SegmentedControl, SettingRow, Toggle } from "../ui";

const SMALL: { value: "ask" | "at_once"; label: string }[] = [
  { value: "ask", label: "Ask first" },
  { value: "at_once", label: "Just do it" },
];

const REPLIES: { value: FocusReplies; label: string }[] = [
  { value: "one", label: "One at a time" },
  { value: "texting", label: "Like texting" },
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
    <Card
      className="grid gap-x-10 gap-y-4 p-4 @[44rem]:grid-cols-[3fr_2fr]"
      data-help="assistant-switches"
    >
      <SettingRow
        label="Assistant"
        spacing="none"
        emphasis="strong"
        description={
          <span className="text-sm text-ink2">
            Reads everything in PM, your contacts too, to give to the AI model you chose, which may
            be in the cloud. Nothing is sent until you press Plan my day, which it then does every
            day by itself, or type a question in Focus, or an app you allowed to asks it.
          </span>
        }
        explain={
          <Explain title="What does the assistant read?">
            <p>
              Your calendar, tasks, projects, milestones, summaries of recent chats, summaries of
              documents, contacts, Pinboard notes, what other mods have saved, and what PM has
              learned about how you like things. For a question in Focus it also searches your files
              and past chats, and takes the parts that fit.
            </p>
            <p>
              It plans your day and answers you from this, and shows you here exactly what it reads
              for the plan. It never looks on the web, and it changes nothing by itself. The switch
              is for this computer only.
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
        label="Let the assistant read contacts"
        spacing="none"
        emphasis="strong"
        description={
          <span className="text-sm text-ink2">
            With their phone numbers, addresses, birthdays and your notes.
          </span>
        }
        explain={
          <Explain title="Whose details does it read?">
            <p>
              Those who matter now: guests of your next events, people with a birthday soon, people
              you met lately, and people on a project that is going on. The others are only counted.
            </p>
            <p>Mods and connected apps get nothing from this.</p>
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
        label="Small changes you ask for"
        spacing="none"
        emphasis="strong"
        description={
          <span className="text-sm text-ink2">
            One task added, moved, changed or ticked off, in your own words.
          </span>
        }
        explain={
          <Explain title="When does it ask first?">
            <p>
              Always, for anything it thought of itself, for more than one thing at once, and for
              deleting, milestones and reminders. Also when the words come from somewhere else, such
              as an answer or a document.
            </p>
            <p>Whatever it changes is listed below, and you can undo it at any time.</p>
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
        label="Answers in Focus"
        spacing="none"
        emphasis="strong"
        description={
          <span className="text-sm text-ink2">
            One at a time under the box, or all of them above it, like messages.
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
    </Card>
  );
}
