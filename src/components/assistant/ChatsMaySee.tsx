// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What every chat may see of PM (#1442), in the Assistant page in Settings: ask, always or never, for each kind. A chat
// can search the web, so it isn't the assistant and starts with nothing (Atlas, 29-12-2026). A chat's own
// answers are in the chat, by its message box.

import { useEffect, useState } from "react";
import { useKeepRead, useLastRead } from "../../lib/kept";
import { CHAT_AREAS, tellChatAccessChanged } from "../../lib/chatAccess";
import { chatAccess, setChatAccessRule } from "../../lib/ipc";
import type { ChatAccessRule, ChatArea, ChatAreaState } from "../../lib/types";
import { Callout, Explain, SectionLabel, SegmentedControl, SettingRow } from "../ui";
import { say } from "../../kit/lib/words";

const RULES: { value: ChatAccessRule; label: string }[] = [
  { value: "ask", label: say("Ask") },
  { value: "always", label: say("Always") },
  { value: "never", label: say("Never") },
];

export function ChatsMaySee() {
  const [states, setStates] = useState<ChatAreaState[] | null>(
    useLastRead("assistant.chats", null),
  );
  useKeepRead("assistant.chats", states);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let here = true;
    chatAccess(null)
      .then((now) => here && setStates(now))
      .catch((e) => here && setError(String(e)));
    return () => {
      here = false;
    };
  }, []);

  async function change(area: ChatArea, rule: ChatAccessRule) {
    setError(null);
    try {
      setStates(await setChatAccessRule([area], rule));
      tellChatAccessChanged();
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <section
      id="sec-assistant-chats"
      className="@container"
      data-settings-section
      aria-labelledby="chats-may-see"
      data-help="chats-may-see"
    >
      <SectionLabel
        id="chats-may-see"
        explain={
          <Explain title={say("Why are chats separate?")}>
            <p>
              {say(
                "A chat can search the web, so it sees nothing of yours until you allow it. With Ask, PM asks in the chat when a question needs something, and your answer is for that chat.",
              )}
            </p>
            <p>
              {say(
                "Never also takes back what you allowed in single chats. A project's own chat only ever sees that project, and the contacts you ask about.",
              )}
            </p>
          </Explain>
        }
      >
        {say("What chats can see")}
      </SectionLabel>
      <p className="mt-1 text-sm text-ink3">
        {say("What a question needs goes to the AI model that answers, which may be in the cloud.")}
      </p>
      {error && (
        <Callout size="md" className="mt-3">
          {error}
        </Callout>
      )}
      {states && (
        <div className="mt-3 grid gap-x-10 gap-y-4 @[52rem]:grid-cols-2">
          {states.map(({ area, rule }) => (
            <SettingRow
              key={area}
              label={CHAT_AREAS[area].label}
              spacing="none"
              description={<span className="text-sm text-ink3">{CHAT_AREAS[area].holds}</span>}
            >
              {(a11y) => (
                <SegmentedControl
                  {...a11y}
                  options={RULES}
                  value={rule}
                  onChange={(next) => void change(area, next)}
                />
              )}
            </SettingRow>
          ))}
        </div>
      )}
    </section>
  );
}
