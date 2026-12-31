// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "PM data", by the message box: what this chat may see of PM (#1442), to look at and to change. PM asks
// when a question needs something (ChatAccessCard); this is for the rest, and for taking a yes back.

import { useCallback, useEffect, useRef, useState } from "react";
import { CHAT_ACCESS_EVENT, CHAT_AREAS, inShort } from "../lib/chatAccess";
import { answerChatAccess, chatAccess } from "../lib/ipc";
import type { ChatArea, ChatAreaState } from "../lib/types";
import { Callout, Popover, SettingRow, Toggle } from "./ui";
import { say } from "../kit/lib/words";

export function ChatAccessButton({
  conversationId,
  refreshKey,
}: {
  conversationId: number | null;
  /** Changes when a message lands or a card was answered, either of which may have changed it. */
  refreshKey: string;
}) {
  const [states, setStates] = useState<ChatAreaState[] | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useRef(conversationId);
  shown.current = conversationId;

  const read = useCallback(() => {
    chatAccess(conversationId)
      .then((now) => shown.current === conversationId && setStates(now))
      .catch(() => shown.current === conversationId && setStates(null));
  }, [conversationId]);
  useEffect(() => read(), [read, refreshKey]);
  useEffect(() => setOpen(false), [conversationId]);
  useEffect(() => {
    window.addEventListener(CHAT_ACCESS_EVENT, read);
    return () => window.removeEventListener(CHAT_ACCESS_EVENT, read);
  }, [read]);

  if (!states) return null;

  async function change(area: ChatArea, allow: boolean) {
    if (conversationId === null) return;
    setError(null);
    try {
      const now = await answerChatAccess(conversationId, [area], allow);
      if (shown.current === conversationId) setStates(now);
    } catch (e) {
      setError(String(e));
    }
  }

  const short = inShort(states);
  return (
    <Popover
      side="top"
      align="left"
      open={open}
      onOpenChange={setOpen}
      ariaLabel={say("What this chat can see")}
      panelClassName="w-[min(90vw,24rem)] max-h-[60vh] overflow-y-auto"
      trigger={({ toggle }) => (
        <button
          type="button"
          onClick={toggle}
          title={say("What this chat can see of your PM data")}
          data-help="chat-access"
          className="flex shrink-0 items-center gap-1.5 rounded-[var(--radius-sm)] border border-ink4 px-2 py-1 text-xs text-ink3 hover:text-ink"
        >
          {say("PM data: {short}", { short })}
        </button>
      )}
    >
      <div className="flex flex-col gap-3 p-4 text-sm">
        <div>
          <h2 className="font-semibold text-ink">{say("What this chat can see")}</h2>
          <p className="mt-1 text-xs text-ink3">
            {conversationId === null
              ? say(
                  "PM asks when a question needs something. You can change it here once the chat has started.",
                )
              : say("What a question needs from here goes to the AI model that answers.")}
          </p>
        </div>
        {states.map(({ area, allowed, rule }) => (
          <SettingRow
            key={area}
            label={CHAT_AREAS[area].label}
            spacing="none"
            description={
              rule === "never" ? (
                <span className="text-xs text-ink3">
                  {say("Off for every chat, in Settings, under Assistant.")}
                </span>
              ) : undefined
            }
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={allowed}
                disabled={conversationId === null || rule === "never"}
                onChange={(on) => void change(area, on)}
              />
            )}
          </SettingRow>
        ))}
        {error && <Callout size="sm">{error}</Callout>}
      </div>
    </Popover>
  );
}
