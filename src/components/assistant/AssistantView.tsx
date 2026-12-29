// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Assistant tab (#1440): the assistant's one home. You talk to it in the Focus box, not here; this is
// where you see what it is allowed to do and what it knows. Its switches are first, with the notice of
// where things may go, and below them one section for each thing there is to look at: its plan of the day
// (#1444), and what it reads (#1441). What it changed (#1445), and its other choices, belong here too when
// they exist: a section goes above "What it reads", a choice goes in the card with the switches.
//
// PM keeps the answers to the switches, for this computer only; what shows here is what PM said back.

import { useEffect, useState } from "react";
import { assistantState, setAssistantContacts, setAssistantOn } from "../../lib/ipc";
import type { AssistantSwitches as Switches } from "../../lib/types";
import { Callout, Explain } from "../ui";
import { AssistantModel } from "./AssistantModel";
import { AssistantReads } from "./AssistantReads";
import { AssistantSwitches } from "./AssistantSwitches";
import { DailyPlan } from "./DailyPlan";
import { SOURCES, SourceIcon } from "./sources";

const standing = (now: Switches | null) => {
  if (now === null) return "Loading…";
  if (!now.on) return "Off on this computer";
  return now.contacts ? "On" : "On, without your contacts";
};

export function AssistantView({ onOpenModels }: { onOpenModels?: () => void }) {
  const [switches, setSwitches] = useState<Switches | null>(null);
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
                It looks over everything in PM at once and plans your day. It is still being built:
                for now it reads and plans, and it changes nothing by itself. This tab shows you
                exactly what it reads.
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
          />
          {switches?.on && <DailyPlan onOpenModels={onOpenModels} />}
          <AssistantModel onOpenModels={onOpenModels} />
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
        What it reads once it is on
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
