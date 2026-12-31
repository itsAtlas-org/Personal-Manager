// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What other apps on this computer asked the assistant, and what each was told, so the person can see what
// left PM that way. An app asks only once it was given that tick (Settings › Connected apps). Both texts are
// shown as plain words: the question is another program's, and the answer went to it as it stands here.
// Nothing is shown until an app has asked something.

import { useCallback, useEffect, useState } from "react";
import { assistantAppTalk, clearAssistantAppTalk, onAssistantChanged } from "../../lib/ipc";
import { formatDateTime } from "../../lib/format";
import type { AssistantAppTalk } from "../../lib/types";
import { modBody, modText } from "../mods/modText";
import { Button, Callout, SectionLabel } from "../ui";
import { say } from "../../kit/lib/words";

/** How many show before "Show all". */
const FEW = 3;

export function AssistantApps() {
  const [talk, setTalk] = useState<AssistantAppTalk[]>([]);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      setTalk(await assistantAppTalk());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void read();
    const stop = onAssistantChanged(() => void read());
    return () => void stop.then((off) => off());
  }, [read]);

  async function clear() {
    try {
      await clearAssistantAppTalk();
      await read();
    } catch (e) {
      setError(String(e));
    }
  }

  if (talk.length === 0) return error ? <Callout size="md">{error}</Callout> : null;
  return (
    <section
      id="sec-assistant-apps"
      data-settings-section
      aria-labelledby="assistant-apps"
      data-help="assistant-apps"
    >
      <SectionLabel
        id="assistant-apps"
        action={
          <Button variant="tertiary" onClick={() => void clear()}>
            {say("Clear")}
          </Button>
        }
      >
        {say("What apps asked it")}
      </SectionLabel>
      {error && <Callout className="mt-3">{error}</Callout>}
      <div className="mt-3">
        <ul className="divide-y divide-rule">
          {talk.slice(0, all ? undefined : FEW).map((t) => (
            <li key={`${t.asked_at} ${t.app}`} className="py-2.5 [overflow-wrap:anywhere]">
              <p className="whitespace-pre-wrap text-sm font-medium text-ink">
                {modBody(t.question)}
              </p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-ink2">{modBody(t.answer)}</p>
              <p className="mt-1 text-xs text-ink3">
                {modText(t.app)} · <span className="font-num">{formatDateTime(t.asked_at)}</span>{" "}
                {t.local ? (
                  ` ${say("· {model} on your own server", { model: modText(t.model) })}`
                ) : (
                  <>
                    {" · "}
                    {modText(t.model)}
                  </>
                )}
              </p>
            </li>
          ))}
        </ul>
      </div>
      {talk.length > FEW && (
        <Button variant="tertiary" className="mt-2" onClick={() => setAll(!all)}>
          {all ? say("Show fewer") : say("Show all {n}", { n: talk.length })}
        </Button>
      )}
    </section>
  );
}
