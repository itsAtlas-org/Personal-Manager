// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Type-ahead: let someone write their next message while PM is still answering the last one (#152).
//
// **This is sugar over a backend that will not tolerate it.** A turn-pair is one user message and its
// reply, and `chat::assert_user_turn_allowed` refuses a second consecutive user turn at the write
// layer — so stacked messages must never reach it. Everything here exists to keep that true while the
// UI pretends otherwise:
//
//   * messages leave the queue **one at a time, in order**, and the next only starts once the previous
//     exchange has been persisted (`send` resolves at that point);
//   * a failed send **stops the queue** and puts its message back at the head. Continuing would be the
//     one way to genuinely break alternation: if a turn failed after its user message was inserted but
//     before the reply, the next send hits the alternation guard and errors too. Stopping also means a
//     dead API key doesn't burn the whole queue against it, one message at a time. The one carve-out
//     is a failure that lands after the user has already left that conversation: there the message is
//     dropped rather than re-queued, because the queue it would go back into belongs to a different
//     chat (see `generation`);
//   * nothing is dropped and nothing is reordered — a stopped queue keeps everything, in sequence,
//     for the user to resume or delete.
//
// Draining is a promise chain guarded by a ref, deliberately NOT an effect watching a `busy` flag.
// An effect sees the state of the render it was scheduled in, so the moment two sends land in one
// tick it either fires twice (two user turns in flight — exactly what must never happen) or not at
// all. A single serialised loop cannot do either.
//
// Nothing is persisted. A queued message has not been said yet; surviving a restart as a message
// about to be sent into a conversation the user may have moved on from is worse than losing it.

import { useCallback, useRef, useState } from "react";

import type { WebChoice } from "./types";

/** How many messages may wait BEHIND the one in flight. Small on purpose: the queue is for finishing
 *  a thought that arrived while PM was talking, not for scripting a conversation in advance — and
 *  every extra queued message is one more written against a reply the user has not read yet. */
export const QUEUE_LIMIT = 3;

export interface QueuedMessage {
  /** Stable per-message id so a chip can be removed without matching on text (two identical
   *  messages are perfectly legal). */
  id: number;
  text: string;
  /** What the Web button said for this message. It stays with the message, through a wait, an edit
   *  and a retry, whatever the button says by then. */
  web: WebChoice;
}

export interface SendQueue {
  /** The messages still waiting. The one in flight is NOT here — it is already on screen as the
   *  optimistic user bubble, and showing it twice would read as a duplicate. */
  queued: QueuedMessage[];
  /** A send failed, so draining paused with everything still queued. */
  stalled: boolean;
  /**
   * The message whose send failed, while it is still waiting — otherwise null.
   *
   * It goes null when the user takes that message back, which is the second branch of what to do
   * about a failure: forget it and send the rest. The queue deliberately does NOT resume by itself
   * there (deleting a message is not the same as asking for the others to go), so this exists to
   * keep the offer honest — a banner still saying "that didn't send" and a button still saying "try
   * again" would both be naming a message that no longer exists anywhere on screen.
   */
  failedId: number | null;
  /** Whether another message would exceed [`QUEUE_LIMIT`]. */
  full: boolean;
  /** Queue `text` and start (or continue) draining; `web` is the composer's Web button, for this
   *  message alone. Returns false when the queue is full, so the caller can keep the user's draft in
   *  the box rather than swallowing it. */
  enqueue: (text: string, web?: WebChoice) => boolean;
  /** Drop one waiting message. */
  remove: (id: number) => void;
  /** Replace a waiting message's text. A no-op once it has gone out — a sent message cannot be
   *  un-said, and silently rewriting the next one instead would be worse than doing nothing. */
  edit: (id: number, text: string) => void;
  /** Pause dispatch while an editor is open, and release it when the editor closes.
   *
   *  Not optional. Without it, a reply landing mid-edit sends the message as it was BEFORE the edit
   *  and the row vanishes from under the cursor — the user's correction discarded and the version
   *  they were fixing sent anyway. Nothing else in the queue is time-critical enough to justify that. */
  hold: (on: boolean) => void;
  /** Try again after a failure, from the message that failed. */
  resume: () => void;
  /** Discard everything, without sending. Call when the conversation on screen changes — queued text
   *  was written for the chat the user was looking at, and delivering it to another is worse than
   *  losing it. */
  clear: () => void;
}

/**
 * Serialise sends so the UI can accept them faster than the backend will take them.
 *
 * `send` resolves `true` when the exchange completed and `false` when it did not; it must never
 * reject (both chat views already swallow their own errors into visible state).
 *
 * `answering` is the exchange under way in the chat on screen, if any (lib/chatAnswering): one the
 * queue didn't send itself counts too, and nothing is sent into that chat before it is over.
 */
export function useSendQueue(
  send: (text: string, web: WebChoice) => Promise<boolean>,
  answering: () => Promise<boolean> | undefined = () => undefined,
): SendQueue {
  const [queued, setQueued] = useState<QueuedMessage[]>([]);
  const [stalled, setStalledState] = useState(false);
  const [failedId, setFailedId] = useState<number | null>(null);
  // `stalled` as it is now, for `hold`. Read from a render, it made `hold` a new function each time a
  // send failed. `QueuedMessages` then let go of the one it had, which still said "not stalled", and
  // the message that had just failed was sent again: two requests, perhaps two bills, for one press.
  const stalledNow = useRef(false);
  const setStalled = useCallback((on: boolean) => {
    stalledNow.current = on;
    setStalledState(on);
  }, []);

  // The queue itself lives in a ref, with `queued` as its render mirror. The drain loop reads it
  // between awaits, and state read through a closure would be whatever it was when the loop started.
  const pending = useRef<QueuedMessage[]>([]);
  const draining = useRef(false);
  // Dispatch is paused while an editor is open. A ref, not state: the drain loop tests it between
  // awaits, and a value captured when the loop started would be stale by exactly the moment it matters.
  const held = useRef(false);
  // Bumped by `clear()`, and by nothing else. A send already in flight when the conversation changed
  // belongs to a chat that is no longer on screen, and emptying the array cannot reach it — its
  // message is a closure local inside the drain loop, removed before the await. Compared, never
  // counted, so two overlapping conversation switches can't confuse it.
  const generation = useRef(0);
  const nextId = useRef(1);
  const sendRef = useRef(send);
  sendRef.current = send;
  const answeringRef = useRef(answering);
  answeringRef.current = answering;

  // Publish the render mirror, and drop the "this one failed" marker if that message is no longer
  // waiting. Every mutation goes through here, so the marker cannot outlive its message — whether it
  // left by being removed, by being emptied in the editor, or by the queue being cleared wholesale.
  const publish = useCallback(() => {
    setQueued(pending.current);
    setFailedId((id) => (id !== null && pending.current.some((m) => m.id === id) ? id : null));
  }, []);

  const drain = useCallback(async () => {
    if (draining.current) return; // one loop, always — see the note on effects above
    draining.current = true;
    try {
      while (pending.current.length > 0 && !held.current) {
        const answered = answeringRef.current();
        if (answered) {
          // A question that didn't come through here is being answered in this chat. The message keeps
          // its place on screen and goes once that answer is in; if there was none, it waits for a word,
          // as after any failure. The loop ends meanwhile: it would hold up the next chat's messages.
          const asked = generation.current;
          void answered.then((ok) => {
            if (asked !== generation.current || pending.current.length === 0) return;
            if (ok) void drain();
            else setStalled(true);
          });
          return;
        }
        const [head, ...rest] = pending.current;
        // Removed BEFORE sending: from here on it is in flight, and the chips must show only what is
        // still waiting.
        pending.current = rest;
        publish();
        const gen = generation.current;
        const ok = await sendRef.current(head.text, head.web);
        if (!ok) {
          // The user left that conversation mid-send. Dropping this message is the call `clear`
          // already made for everything behind it; re-queueing would deliver it into the chat that
          // replaced it, and stalling would name a failure in a chat that is gone. `continue`, NOT
          // `return`: anything the new conversation queued while this send was awaiting has no
          // runner of its own — the `draining` guard made its `enqueue`'s `drain()` a no-op, and
          // `clear()` starts no loop — so returning would strand it silently with `stalled` false.
          // Alternation is safe either way: `assert_user_turn_allowed` is per-conversation.
          if (gen !== generation.current) continue;
          // Back at the head, so order survives a failure and the user resumes from where it broke.
          pending.current = [head, ...pending.current];
          publish();
          setStalled(true);
          // After `publish`, which would otherwise clear a marker set before the message was back.
          setFailedId(head.id);
          return;
        }
      }
    } finally {
      draining.current = false;
    }
  }, [publish, setStalled]);

  const enqueue = useCallback(
    (text: string, web: WebChoice = "off") => {
      if (pending.current.length >= QUEUE_LIMIT) return false;
      pending.current = [...pending.current, { id: nextId.current++, text, web }];
      publish();
      setStalled(false);
      void drain();
      return true;
    },
    [drain, publish, setStalled],
  );

  const remove = useCallback(
    (id: number) => {
      pending.current = pending.current.filter((m) => m.id !== id);
      publish();
      // Removing the message that failed clears the stall: there is nothing left blocking the queue,
      // and leaving the warning up would describe a state that no longer exists.
      if (pending.current.length === 0) setStalled(false);
    },
    [publish, setStalled],
  );

  const edit = useCallback(
    (id: number, text: string) => {
      const trimmed = text.trim();
      // An empty edit is a deletion by another name; treat it as one rather than queueing a blank
      // message the backend would reject.
      pending.current = trimmed
        ? pending.current.map((m) => (m.id === id ? { ...m, text: trimmed } : m))
        : pending.current.filter((m) => m.id !== id);
      publish();
      if (pending.current.length === 0) setStalled(false);
    },
    [publish, setStalled],
  );

  const hold = useCallback(
    (on: boolean) => {
      held.current = on;
      // Releasing restarts the loop, which the hold may have exited. Not on stall: a stalled queue
      // waits for an explicit retry, and closing an editor is not one.
      if (!on && !stalledNow.current) void drain();
    },
    [drain],
  );

  const resume = useCallback(() => {
    setStalled(false);
    void drain();
  }, [drain, setStalled]);

  const clear = useCallback(() => {
    pending.current = [];
    publish();
    setStalled(false);
    // A hold belongs to an editor that is going away with the conversation; leaving it set would
    // freeze the next chat's queue with nothing on screen to explain why.
    held.current = false;
    // Anything already in flight was written for the conversation being left — see `drain`. Only
    // here, so an ordinary failure (and its retry) keeps behaving exactly as it always has.
    generation.current += 1;
  }, [publish, setStalled]);

  return {
    queued,
    stalled,
    failedId,
    full: queued.length >= QUEUE_LIMIT,
    enqueue,
    remove,
    edit,
    hold,
    resume,
    clear,
  };
}
