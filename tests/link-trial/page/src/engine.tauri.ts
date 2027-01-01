// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Channel, invoke } from "@tauri-apps/api/core";
import type { Engine, Note, Now, Policy } from "./engine";

/** The real engine, in the app's own process. */
export function tauriEngine(): Engine {
  let note: (note: Note) => void = () => {};
  let doc: (body: Uint8Array) => void = () => {};
  const ears = () => {
    // One line for both, so that they stay in order: text for a note, bytes for a document.
    const channel = new Channel<Note | ArrayBuffer>();
    channel.onmessage = (message) => {
      if (message instanceof ArrayBuffer) doc(new Uint8Array(message));
      else note(message);
    };
    return channel;
  };
  // One at a time: the app would otherwise be free to take two in either order.
  let last: Promise<unknown> = Promise.resolve();
  const inOrder = (work: () => Promise<void>) => {
    const done = last.then(work);
    last = done.catch(() => {});
    return done;
  };
  return {
    host: (policy: Policy) => invoke<string>("host", { policy, ears: ears() }),
    join: (code, policy) => invoke<void>("join", { code, policy, ears: ears() }),
    onNote: (hear) => void (note = hear),
    onDoc: (hear) => void (doc = hear),
    sendDoc: (channel, body) =>
      inOrder(() => invoke<void>("send_doc", body, { headers: { channel } })),
    measure: () => invoke<void>("measure"),
    setPolicy: (policy) => invoke<void>("set_policy", { policy }),
    setOffline: (offline) => invoke<void>("set_offline", { offline }),
    now: () => invoke<Now>("now"),
    save: (text) => {
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", "");
      return invoke<string>("save", { text, stamp });
    },
  };
}
