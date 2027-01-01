// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The way to PM's engine (src-tauri, the same commands as on the desktop) and to Android (`phone`).

const tauri = window.__TAURI__;

/** Ask the engine for something. It rejects with words for a person. */
export const call = (name, args = {}) => tauri.core.invoke(name, args);

/** Hear of something from the engine. */
export const on = (name, then) => tauri.event.listen(name, (e) => then(e.payload));

/** What the engine or Android sends over time while it works goes to `hear`. */
export function channel(hear) {
  const it = new tauri.core.Channel();
  it.onmessage = hear;
  return it;
}

/** Asks that put something of Android's over PM: until they are answered, or for a moment when nothing is. */
const OVER = { prove: 1, forgot: 1, notify: 1, healthask: 1 };
const ELSEWHERE = { enrol: 1, unlimited: 1, settings: 1, open: 1, share: 1, show: 1 };
let sent = 0;
/** Whether PM itself sent the person away just now. */
export const sentAway = () => Date.now() < sent;
async function over(what) {
  sent = Infinity;
  try {
    return await what();
  } finally {
    sent = Date.now() + 1500;
  }
}
/** Ask the engine for something before which it has Android ask "Is it you?". */
export const asking = (name, args) => over(() => call(name, args));

/** Ask Android for something (src-tauri/src/phone/ask.rs). `hear` gets what comes back over time. */
export async function phone(ask, args = {}, hear) {
  const tell = () => tauri.core.invoke("phone", { ask, args, channel: hear && channel(hear) });
  if (ELSEWHERE[ask]) sent = Date.now() + 3000;
  return OVER[ask] ? over(tell) : tell();
}

/** OpenRouter's refusals come with its own answer in them, as a program reads it. */
const OPENROUTER = {
  401: "OpenRouter says your key isn’t right. Put it in again under Settings, PM’s assistant.",
  402: "Your OpenRouter account has no credit left.",
  403: "OpenRouter doesn’t let your key use this model.",
  404: "No company that keeps nothing of yours offers this model. Choose another one.",
  429: "OpenRouter is busy. Try again in a moment.",
};
/** What went wrong, in words. */
export function why(e) {
  const said = typeof e === "string" ? e : (e?.message ?? "That didn’t work.");
  const code = /^OpenRouter request failed \((\d+)/.exec(said)?.[1];
  return code ? (OPENROUTER[code] ?? "OpenRouter couldn’t answer. Try again in a moment.") : said;
}

export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
