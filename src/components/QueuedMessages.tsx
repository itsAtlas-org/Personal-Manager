// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What's waiting to be sent, above the composer (#152).
//
// A queued message is one the user has committed to but PM has not said yet, and the gap between
// those two states is the whole reason this exists. So it shows the message in full rather than a
// count, keeps them in the order they'll go, and lets any of them be changed or taken back — the
// thought that arrived while PM was mid-answer is often half-right, or obsolete, by the time PM
// finishes answering.
//
// Editing PAUSES dispatch (`hold`). Without that, a reply landing while someone is fixing a typo
// sends the message as it was before the fix and the row disappears from under the cursor — the
// correction discarded and the version being corrected sent anyway.
//
// When the queue stops after a failure it says so plainly and offers to try again, rather than
// silently holding messages that look sent.

import { useEffect, useRef, useState } from "react";

import type { QueuedMessage } from "../lib/useSendQueue";
import { Button } from "./ui";
import { say, sayAs } from "../kit/lib/words";

interface Props {
  queued: QueuedMessage[];
  stalled: boolean;
  /** The message that failed, while it is still waiting — see `SendQueue.failedId`. Once the user
   *  takes it back there is nothing left to retry, only the rest to get on with. */
  failedId: number | null;
  onRemove: (id: number) => void;
  onEdit: (id: number, text: string) => void;
  onHold: (on: boolean) => void;
  onResume: () => void;
}

export function QueuedMessages({
  queued,
  stalled,
  failedId,
  onRemove,
  onEdit,
  onHold,
  onResume,
}: Props) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  // The hold is released on unmount too: leaving the chat with an editor open would otherwise freeze
  // the next conversation's queue with nothing on screen to explain it. On unmount ONLY, through a ref:
  // letting go is what sets the queue going, so doing it whenever `onHold` changed could send a message
  // nobody had asked to send.
  const latestHold = useRef(onHold);
  latestHold.current = onHold;
  useEffect(() => () => latestHold.current(false), []);

  // A held message can still be removed from under the editor (or the queue cleared on a chat
  // switch). If the row being edited is gone, close the editor and release rather than holding
  // dispatch for something that no longer exists.
  useEffect(() => {
    if (editingId !== null && !queued.some((m) => m.id === editingId)) {
      setEditingId(null);
      onHold(false);
    }
  }, [queued, editingId, onHold]);

  function beginEdit(m: QueuedMessage) {
    setEditingId(m.id);
    setDraft(m.text);
    onHold(true);
  }

  function commit() {
    if (editingId === null) return;
    onEdit(editingId, draft);
    setEditingId(null);
    onHold(false);
  }

  function cancel() {
    setEditingId(null);
    onHold(false);
  }

  if (queued.length === 0) return null;
  return (
    <div className="mx-auto w-full max-w-3xl shrink-0 px-2 pb-1" data-help="chat-queue">
      {/* Polite, not assertive: these appear while a reply is streaming, and an assertive region
          would interrupt the reply being read out. */}
      <ul aria-live="polite" className="flex flex-col gap-1">
        {queued.map((m) => (
          <li
            key={m.id}
            className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-border bg-surface px-2 py-1"
          >
            <span className="shrink-0 text-xs font-semibold text-ink3">
              {editingId === m.id ? sayAs("a message being changed", "Editing") : say("Queued")}
              {m.web === "on" ? ` ${say("· web")}` : ""}
            </span>
            {editingId === m.id ? (
              <input
                ref={inputRef}
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                // Blur commits rather than cancels: clicking away from an edit you just made and
                // finding it reverted is the more surprising of the two.
                onBlur={commit}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commit();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancel();
                  }
                }}
                aria-label={say("Edit this queued message")}
                className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-ink4 bg-bg px-1.5 py-0.5 text-xs text-ink2"
              />
            ) : (
              <button
                type="button"
                onClick={() => beginEdit(m)}
                title={say("Edit before it sends")}
                aria-label={say('Edit "{text}"', { text: m.text })}
                className="min-w-0 flex-1 truncate text-left text-xs text-ink2 hover:text-ink"
              >
                {m.text}
              </button>
            )}
            <button
              type="button"
              onClick={() => onRemove(m.id)}
              aria-label={say('Don\'t send "{text}"', { text: m.text })}
              title={say("Take this one back")}
              className="shrink-0 rounded-[var(--radius-sm)] px-1 text-xs text-ink3 transition-colors hover:text-ink"
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      {stalled && (
        <div className="mt-1 flex items-center gap-2">
          {/* Two different situations, and the same sentence would be wrong in one of them. While
              the failed message is still here, the offer is to retry IT. Once the user has taken it
              back, there is nothing that didn't send any more — only the rest, waiting on a word. */}
          <p className="flex-1 text-xs text-[var(--st-due)]">
            {failedId !== null
              ? say("That didn’t send, so the rest are still waiting.")
              : say("The rest are still waiting.")}
          </p>
          <Button variant="tertiary" onClick={onResume}>
            {failedId !== null ? say("Try again") : say("Continue queue")}
          </Button>
        </div>
      )}
    </div>
  );
}
