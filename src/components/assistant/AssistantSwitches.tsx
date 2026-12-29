// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's two switches (#1441), at the top of its tab. This is the one place that says what the
// assistant reads and where that may go, contacts included, so the words beside the switches are the
// notice Atlas asked for (29-12-2026) and stay on screen, on or off.

import type { AssistantSwitches as Switches } from "../../lib/types";
import { Card, Explain, SettingRow, Toggle } from "../ui";

interface AssistantSwitchesProps {
  /** What PM last said; null until it has answered. */
  switches: Switches | null;
  busy: boolean;
  onAssistant: (on: boolean) => void;
  onContacts: (on: boolean) => void;
}

export function AssistantSwitches({
  switches,
  busy,
  onAssistant,
  onContacts,
}: AssistantSwitchesProps) {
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
            be in the cloud. Nothing is sent until you press Plan my day; after that it plans every
            day by itself.
          </span>
        }
        explain={
          <Explain title="What does the assistant read?">
            <p>
              Your calendar, tasks, projects, milestones, summaries of recent chats, summaries of
              documents, contacts, Pinboard notes, what other mods have saved, and what PM has
              learned about how you like things. Never the chats themselves.
            </p>
            <p>
              It plans your day from this, and shows you here exactly what it reads. It changes
              nothing by itself. The switch is for this computer only.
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
    </Card>
  );
}
