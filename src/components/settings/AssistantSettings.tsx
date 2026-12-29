// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's two switches (#1441), in Settings, Developer while it is being built. This is the one
// place that says what the assistant reads and where that may go, contacts included, so the words beside
// the switches are the notice Atlas asked for (29-12-2026) and stay on screen. PM keeps the answers, for
// this computer only; what shows here is what PM said back.

import { useEffect, useState } from "react";
import { assistantState, setAssistantContacts, setAssistantOn } from "../../lib/ipc";
import type { AssistantSwitches } from "../../lib/types";
import { Explain, SettingRow, Toggle } from "../ui";

export function AssistantSettings() {
  const [switches, setSwitches] = useState<AssistantSwitches | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let here = true;
    assistantState()
      .then((now) => here && setSwitches(now))
      .catch((e) => here && setError(String(e)));
    return () => {
      here = false;
    };
  }, []);

  async function change(write: Promise<AssistantSwitches>) {
    setBusy(true);
    setError(null);
    try {
      setSwitches(await write);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const waiting = busy || switches === null;
  return (
    <>
      <SettingRow
        label="Assistant"
        spacing="none"
        description="Reads everything in PM, your contacts too, to give to the AI model you chose, which may be in the cloud. Nothing is sent yet."
        explain={
          <Explain title="What does the assistant read?">
            <p>
              Your calendar, tasks, projects, milestones, summaries of recent chats, summaries of
              documents, contacts, Pinboard notes, what other mods have saved, and what PM has
              learned about how you like things. Never the chats themselves.
            </p>
            <p>
              This part only collects it. To see exactly what it collected, open the Dev tab and
              look under Assistant.
            </p>
          </Explain>
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={switches?.on ?? false}
            disabled={waiting}
            onChange={(on) => void change(setAssistantOn(on))}
          />
        )}
      </SettingRow>
      <SettingRow
        label="Let the assistant read contacts"
        description="With their phone numbers, addresses, birthdays and your notes."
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
            onChange={(on) => void change(setAssistantContacts(on))}
          />
        )}
      </SettingRow>
      {error && (
        <p role="alert" className="text-xs text-st-due">
          {error}
        </p>
      )}
    </>
  );
}
