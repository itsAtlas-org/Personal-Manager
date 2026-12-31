// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Let this chat see your calendar?" (#1442). A chat sees nothing of PM until the person says so, and this
// is where PM asks, when a question needs it. Nothing has been sent to a model or to the web by then, and
// the message goes on either way once it is answered.
//
// Focus stays where it is, as with the "not working" card: a live region says what appeared, and the
// buttons are the next Tab stops after the message.

import { useEffect, useId, useState } from "react";
import { CHAT_AREAS, theseOfYours } from "../lib/chatAccess";
import type { AccessAnswer, AccessAsk } from "../lib/useChatStream";
import type { ChatArea } from "../lib/types";
import { Button, Callout, VisuallyHidden } from "./ui";
import { say } from "../kit/lib/words";

export function ChatAccessCard({
  ask,
  onAnswer,
}: {
  ask: AccessAsk;
  /** Rejects when PM couldn't keep the answer; the card then stays. */
  onAnswer: (answer: AccessAnswer) => Promise<void>;
}) {
  const titleId = useId();
  const [left, setLeft] = useState<ChatArea[]>([]);
  const [everyChat, setEveryChat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const title = say("Let this chat see {areas}?", { areas: theseOfYours(ask.areas) });
  useEffect(() => setSaid(title), [title]);
  const chosen = ask.areas.filter((a) => !left.includes(a));

  async function answer(yes: boolean) {
    setBusy(true);
    setError(null);
    try {
      await onAnswer(
        yes
          ? { grant: chosen, refuse: left, everyChat }
          : { grant: [], refuse: ask.areas, everyChat },
      );
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  return (
    <section
      role="group"
      aria-labelledby={titleId}
      data-help="chat-access-ask"
      className="max-h-[50vh] overflow-y-auto border-t border-rule px-4 py-3 font-ui text-sm"
    >
      <div className="mx-auto flex max-w-[48rem] flex-col gap-3">
        <div>
          <h2 id={titleId} className="font-semibold text-ink">
            {title}
          </h2>
          <p className="mt-1 text-ink2">
            {ask.project
              ? say(
                  "Your question seems to need it. Only what belongs to {project}. What it needs from there goes to the AI model that answers, which may be in the cloud.",
                  { project: ask.project },
                )
              : say(
                  "Your question seems to need it. What it needs from there goes to the AI model that answers, which may be in the cloud.",
                )}
          </p>
        </div>
        {ask.areas.length > 1 && (
          <ul className="flex flex-wrap gap-x-5 gap-y-1.5" aria-label={say("What to allow")}>
            {ask.areas.map((area) => (
              <li key={area}>
                <Tick
                  checked={!left.includes(area)}
                  disabled={busy}
                  onChange={(on) =>
                    setLeft((all) => (on ? all.filter((a) => a !== area) : [...all, area]))
                  }
                >
                  {CHAT_AREAS[area].label}
                </Tick>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button
            variant="primary"
            size="md"
            disabled={busy || chosen.length === 0}
            onClick={() => void answer(true)}
          >
            {everyChat ? say("Allow in every chat") : say("Allow in this chat")}
          </Button>
          <Button variant="secondary" size="md" disabled={busy} onClick={() => void answer(false)}>
            {everyChat ? say("Never in chats") : say("Not in this chat")}
          </Button>
          <Tick checked={everyChat} disabled={busy} onChange={setEveryChat}>
            {say("Same for every chat, don't ask again")}
          </Tick>
        </div>
        {error && <Callout size="sm">{error}</Callout>}
      </div>
      <VisuallyHidden role="status" aria-live="polite">
        {said}
      </VisuallyHidden>
    </section>
  );
}

function Tick({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex min-h-6 cursor-pointer items-center gap-2 text-ink2">
      <input
        type="checkbox"
        className="accent-[var(--accent)]"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {children}
    </label>
  );
}
