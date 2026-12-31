// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a window notices for PM's own record (`own_record.rs`, INVARIANTS.md I-50): a call that failed or took
// long, an error nobody caught, and that it stood still. It collects them for two seconds and hands them to
// Rust, which keeps them on this computer. `what`, `place` and `screen` are names out of PM's code and go into
// reports; only `words` can hold anything of the person's.
//
// No import of `ipc.ts`: that file hands every call through here and gives this one its way out.

export interface PageNote {
  kind: "failed" | "slow" | "froze" | "page";
  what: string;
  place?: string;
  screen?: string;
  words?: string;
  ms?: number;
}

/** A call that takes longer than this is noted. */
export const SLOW_MS = 1000;
/** A window that didn't get to its own clock for this long stood still. */
const FROZE_MS = 700;
const TICK_MS = 1000;
/** Longer than this and the computer slept. */
const ASLEEP_MS = 60_000;
const SEND_AFTER_MS = 2000;
/** As many as Rust takes at once. More than that in two seconds is one fault over and over. */
const MOST = 50;

/** Calls that wait for the person: a file dialog, a sign-in in the browser, the system's own question. */
const WAITS_FOR_THE_PERSON =
  /^(pick_|choose_|export_|save_mail_file$|save_meeting_sound$|save_own_record|attach_to_mail_draft$|connect_|link_|request_calendar_access$|ask_contacts_sending|enable_\w+_editing$|allow_|let_|backup_gdrive_connect$|proton_connect$|unlock_app$)/;

let send: ((notes: PageNote[]) => Promise<unknown>) | null = null;
let waiting: PageNote[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let screen = "";

export function sendNotesWith(way: (notes: PageNote[]) => Promise<unknown>): void {
  send = way;
}

/** Hand over what waits. A record that can't be written is no trouble of the person's, so nothing is said. */
export function handOver(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  const notes = waiting;
  waiting = [];
  if (notes.length > 0) void send?.(notes).catch(() => {});
}

function note(it: PageNote): void {
  if (!send || waiting.length >= MOST) return;
  waiting.push({ screen, ...it });
  timer ??= setTimeout(handOver, SEND_AFTER_MS);
}

/** The tab that is open. A mod of somebody else's is only "mod": its name is the person's business. */
export function screenIs(view: string): void {
  const mod = view.startsWith("mod:") ? view.slice(4) : null;
  screen = mod === null ? view : mod.startsWith("atlas.") ? mod : "mod";
}

export function callFailed(cmd: string, error: unknown): void {
  note({ kind: "failed", what: cmd, words: said(error) });
}

/** `streams`: the call reports as it goes, so nobody looks at a page that stands still for it. */
export function callTook(cmd: string, ms: number, streams: boolean): void {
  if (ms < SLOW_MS || streams || WAITS_FOR_THE_PERSON.test(cmd)) return;
  note({ kind: "slow", what: cmd, ms: Math.round(ms) });
}

function said(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "";
}

/** Where in the page's own code an error came from: function, file, line and column, the innermost first. The
 *  engines write a stack in two ways (`at f (url:1:2)` and `f@url:1:2`), some with the message on top, which
 *  is left out here. */
export function framesOf(stack: string | undefined): string {
  const frames: string[] = [];
  for (const line of (stack ?? "").split("\n")) {
    const at = /([\w.-]+\.(?:m?js|tsx?))(?:\?[^:]*)?:(\d+):(\d+)\)?\s*$/.exec(line);
    if (!at) continue;
    const by = /^\s*(?:at\s+)?(?:async\s+)?([\w$.]+)(?:@|\s+\()/.exec(line);
    frames.push(`${by ? `${by[1]}@` : ""}${at[1]}:${at[2]}:${at[3]}`.slice(-160));
    if (frames.length === 6) break;
  }
  return frames.join(" ");
}

/** An error in the page that nothing dealt with. */
export function pageBroke(error: unknown): void {
  const name = error instanceof Error ? error.name : "";
  note({
    kind: "page",
    what: /^[\w.-]{1,80}$/.test(name) ? name : "error",
    place: error instanceof Error ? framesOf(error.stack) : "",
    words: said(error),
  });
}

/** Watch this window for as long as it is there: errors nobody caught, and its clock. */
export function watchThisWindow(first: string): void {
  screenIs(first);
  window.addEventListener("error", (e) => {
    // The browser's way to say that it draws the rest in the next frame. Not a fault.
    if (e.message.startsWith("ResizeObserver loop")) return;
    pageBroke(e.error ?? e.message);
  });
  window.addEventListener("unhandledrejection", (e) => pageBroke(e.reason));
  window.addEventListener("pagehide", handOver);

  let last = performance.now();
  let hidden = document.hidden;
  document.addEventListener("visibilitychange", () => {
    // A window nobody sees has a slow clock on purpose.
    hidden = true;
  });
  setInterval(() => {
    const now = performance.now();
    const late = now - last - TICK_MS;
    last = now;
    const seen = !hidden && !document.hidden;
    hidden = document.hidden;
    if (seen && late > FROZE_MS && late < ASLEEP_MS) {
      note({ kind: "froze", what: "window", ms: Math.round(late) });
    }
  }, TICK_MS);
}
