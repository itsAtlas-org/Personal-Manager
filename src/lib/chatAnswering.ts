// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which chats have an answer under way, whoever asked for it.
//
// A chat takes one question at a time. A second one sent before the first is answered makes Rust take the
// first for the leftover of a failed send and delete it (`chat::discard_dangling_user_turn`), and its
// answer is then kept under the second. The send queue keeps to that for what is typed in a chat, but
// not every question goes through it: one from the Focus box and a "not working" card's re-send go
// straight out, and a project's chat can be open in the Chats tab too, with a queue of its own. So each
// exchange is noted here, by its chat, and a queue looks before it sends.

const underWay = new Map<number, Promise<boolean>>();

/** Do `exchange`: a question sent, its answer in and the chat read again. `true` when it was answered,
 *  and it never rejects, as `useSendQueue`'s `send`. */
export function whileAnswering(convId: number, exchange: () => Promise<boolean>): Promise<boolean> {
  const answered = exchange().finally(() => {
    if (underWay.get(convId) === answered) underWay.delete(convId);
  });
  underWay.set(convId, answered);
  return answered;
}

/** The exchange under way in a chat, if there is one. */
export function answering(convId: number | null): Promise<boolean> | undefined {
  return convId === null ? undefined : underWay.get(convId);
}
