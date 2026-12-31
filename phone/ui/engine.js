// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The way to PM's engine (src-tauri, the same commands as on the desktop) and to Android (`phone`).

const tauri = window.__TAURI__;

/** Ask the engine for something. It rejects with words for a person. */
export const call = (name, args = {}) => tauri.core.invoke(name, args);

/** Hear of something from the engine. */
export const on = (name, then) => tauri.event.listen(name, (e) => then(e.payload));

/** Ask Android for something (src-tauri/src/phone/ask.rs). `hear` gets what comes back over time. */
export async function phone(ask, args = {}, hear) {
  let channel;
  if (hear) {
    channel = new tauri.core.Channel();
    channel.onmessage = hear;
  }
  return tauri.core.invoke("phone", { ask, args, channel });
}

/** What went wrong, in words. */
export const why = (e) => (typeof e === "string" ? e : (e?.message ?? "That didn’t work."));

export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
