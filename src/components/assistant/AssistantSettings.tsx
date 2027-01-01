// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings, Assistant (#1440): the assistant's one home. It had a tab of its own beside Focus until Atlas
// asked for it here (30-12-2026). You talk to it in the Focus box, not here; this is where you see what it is
// allowed to do and what it knows. Its switches are first, with the notice of where things may go and the
// model it uses, and below them one section for each thing there is to look at: what waits for a yes and what
// it changed (#1445), its plan of the day (#1444), what other apps asked it, the documents it watches (#1513),
// what chats may see, which is not the assistant's (#1442), and what it reads (#1441). Another section goes
// above "What the assistant reads" and in the registry, another choice beside the switches.
//
// PM keeps the answers to the switches, for this computer only; what shows here is what PM said back.

import { useEffect, useState } from "react";
import { useKeepRead, useLastRead } from "../../lib/kept";
import {
  assistantState,
  onAssistantChanged,
  setAssistantContacts,
  setAssistantOn,
  setAssistantSmall,
} from "../../lib/ipc";
import { useDevMode } from "../../lib/capabilities";
import type { CalendarAsk } from "../../lib/calendarAsk";
import type { AssistantSwitches as Switches } from "../../lib/types";
import { Callout, Explain, SectionLabel } from "../ui";
import { AssistantApps } from "./AssistantApps";
import { AssistantHealth } from "./AssistantHealth";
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
import { say } from "../../kit/lib/words";

export function AssistantSettings({
  onOpenModels,
  onCalendar,
}: {
  onOpenModels?: () => void;
  onCalendar?: (ask: CalendarAsk) => void;
}) {
  const { devMode } = useDevMode();
  const [switches, setSwitches] = useState<Switches | null>(useLastRead("assistant", null));
  useKeepRead("assistant", switches);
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
    <>
      {error && <Callout size="md">{error}</Callout>}
      <section
        id="sec-assistant-may"
        data-settings-section
        aria-labelledby="assistant-may"
        className="@container"
      >
        <SectionLabel
          id="assistant-may"
          explain={
            <Explain title={say("What is the assistant?")}>
              <p>
                {say(
                  "It looks over everything in PM at once and plans your day, and it can change things for you, once you say yes. You talk to it in the box on Focus. It is still being built: this page shows you exactly what it reads and what it changed.",
                )}
              </p>
            </Explain>
          }
        >
          {say("What it may do")}
        </SectionLabel>
        <AssistantSwitches
          switches={switches}
          busy={busy}
          onAssistant={(on) => void change(setAssistantOn(on))}
          onContacts={(on) => void change(setAssistantContacts(on))}
          onSmall={(atOnce) => void change(setAssistantSmall(atOnce))}
        />
        <AssistantHealth on={switches?.on ?? false} />
        <AssistantModel onOpenModels={onOpenModels} />
      </section>
      {switches?.on && <AssistantWaiting />}
      {switches?.on && <DailyPlan onOpenModels={onOpenModels} />}
      <AssistantLog onCalendar={onCalendar} />
      <AssistantApps />
      <AssistantWatching />
      <ChatsMaySee />
      {switches?.on && <AssistantReads contacts={switches.contacts} />}
      {switches && !switches.on && <WouldRead />}
      {switches?.on && devMode && <AssistantTry />}
    </>
  );
}

/** While it is off nothing is read, so this only names the parts. */
function WouldRead() {
  return (
    <section
      id="sec-assistant-reads"
      data-settings-section
      aria-labelledby="assistant-would-read"
      className="@container"
    >
      <SectionLabel id="assistant-would-read">
        {say("What the assistant reads once it is on")}
      </SectionLabel>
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
