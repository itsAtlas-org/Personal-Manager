// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Assistant tab (#1440): the assistant's one home. You talk to it in the Focus box, not here; this is
// where you see what it is allowed to do and what it knows. Its switches are first, with the notice of
// where things may go and the model it uses, and below them one section for each thing there is to look at:
// its plan of the day (#1444), what waits for a yes and what it changed (#1445), the documents it watches
// (#1513), what other apps asked it, what chats may see, which is not the assistant's (#1442), and what it
// reads (#1441). Another section goes above "What the assistant
// reads", another choice in the card with the switches.
//
// PM keeps the answers to the switches, for this computer only; what shows here is what PM said back.

import { useEffect, useState } from "react";
import {
  assistantState,
  onAssistantChanged,
  setAssistantContacts,
  setAssistantOn,
  setAssistantSmall,
} from "../../lib/ipc";
import { useDevMode } from "../../lib/capabilities";
import type { AssistantSwitches as Switches } from "../../lib/types";
import { Callout, Explain } from "../ui";
import { AssistantApps } from "./AssistantApps";
import { AssistantLog } from "./AssistantLog";
import { AssistantModel } from "./AssistantModel";
import { AssistantReads } from "./AssistantReads";
import { AssistantSwitches } from "./AssistantSwitches";
import { AssistantTry } from "./AssistantTry";
import { AssistantWaiting } from "./AssistantWaiting";
import { AssistantWatching } from "./AssistantWatching";
import { ChatsMaySee } from "./ChatsMaySee";
import { DailyPlan } from "./DailyPlan";
import { SOURCES, SourceIcon } from "./sources";

const standing = (now: Switches | null) => {
  if (now === null) return "Loading…";
  if (!now.on) return "Off on this computer";
  return now.contacts ? "On" : "On, without your contacts";
};

export function AssistantView({ onOpenModels }: { onOpenModels?: () => void }) {
  const { devMode } = useDevMode();
  const [switches, setSwitches] = useState<Switches | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let here = true;
    const read = () =>
      assistantState()
        .then((now) => here && setSwitches(now))
        .catch((e) => here && setError(String(e)));
    void read();
    // The choice about small changes can also be made under the change itself.
    const stop = onAssistantChanged(() => void read());
    return () => {
      here = false;
      void stop.then((off) => off());
    };
  }, []);

  async function change(write: Promise<Switches>) {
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

  return (
    <div className="flex h-full flex-col">
      <header className="pm-screen-head">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <h1 className="pm-h1">Assistant</h1>
            <Explain title="What is the assistant?">
              <p>
                It looks over everything in PM at once and plans your day, and it can change things
                for you, once you say yes. It is still being built: this tab shows you exactly what
                it reads and what it changed.
              </p>
            </Explain>
          </div>
          <p className="mt-1 text-sm text-ink3">{error && !switches ? "" : standing(switches)}</p>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="@container flex max-w-6xl flex-col gap-6 px-6 py-6">
          {error && <Callout size="md">{error}</Callout>}
          <AssistantSwitches
            switches={switches}
            busy={busy}
            onAssistant={(on) => void change(setAssistantOn(on))}
            onContacts={(on) => void change(setAssistantContacts(on))}
            onSmall={(atOnce) => void change(setAssistantSmall(atOnce))}
          />
          <AssistantModel onOpenModels={onOpenModels} />
          {switches?.on && <DailyPlan onOpenModels={onOpenModels} />}
          {switches?.on && devMode && <AssistantTry />}
          {switches?.on && <AssistantWaiting />}
          <AssistantWatching />
          <AssistantLog />
          <AssistantApps />
          <ChatsMaySee />
          {switches?.on && <AssistantReads contacts={switches.contacts} />}
          {switches && !switches.on && <WouldRead />}
        </div>
      </div>
    </div>
  );
}

/** While it is off nothing is read, so this only names the parts. */
function WouldRead() {
  return (
    <section aria-labelledby="assistant-would-read">
      <h2 id="assistant-would-read" className="pm-h2">
        What the assistant reads once it is on
      </h2>
      <ul className="mt-3 grid gap-x-6 gap-y-2.5 text-sm text-ink2 @[30rem]:grid-cols-2 @[48rem]:grid-cols-3">
        {Object.entries(SOURCES).map(([kind, { label, d }]) => (
          <li key={kind} className="flex items-center gap-2.5">
            <SourceIcon d={d} />
            {label}
          </li>
        ))}
      </ul>
    </section>
  );
}
