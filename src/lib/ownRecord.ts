// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a window notices for PM's own record (`own_record.rs`, INVARIANTS.md I-50): a call that failed or took
// long, an error nobody caught, and that it stood still. It collects them for two seconds and hands them to
// Rust, which keeps them on this computer. `what`, `place` and `screen` are names out of PM's code and go into
// reports; only `words` can hold anything of the person's.
//
// Once the person said yes to that (`recordActions`), the main window also notes what they do: the command a
// press led to, and how long each tab was in use. Never the button's words or what was typed.
//
// No import of `ipc.ts`: that file hands every call through here and gives this one its way out.

export interface PageNote {
  kind: "failed" | "slow" | "froze" | "page" | "did" | "time";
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

/** A call that begins this soon after a press is what the press was for. */
const FROM_A_PRESS_MS = 500;
/** Nobody touched PM for this long: the tab is open, but not in use. */
const AWAY_MS = 2 * 60_000;
/** A mod's page is a frame of its own, and nothing pressed in there shows here. */
const AWAY_IN_A_MOD_MS = 10 * 60_000;
/** Time in a tab is written down at least this often, so that a crash loses little of it. */
const TIME_AFTER_MS = 5 * 60_000;
/** The keys that press something. Every other key is typing, and in a text so is all but Enter. */
const PRESSES = /^(Enter| |Delete|Escape)$/;
/** Commands that change something. */
const CHANGES =
  /^(accept|add|adopt|allow|answer|apply|approve|archive|ask|assign|attach|backup_now|backup_to|bring|cancel|change|choose|clear|close|commit|compress|confirm|connect|continue|copy|create|decide|delete|destroy|detach|discard|disconnect|dismiss|download|drop|enable|export|file|forget|help|import|ingest|install|join|keep|label|leave|let|link|make|mark|merge|move|pause|pick|pin|plan|promote|propose|pull|put|rate|rebuild|reindex|relate|remove|rename|reorder|repair|reschedule|reset|resolve|respond|restore|resume|retag|retry|revise|run|save|scan|send|set|share|star|start|stop|switch|sync|trash|turn|undo|uninstall|unlabel|unlink|unlock|update|watch|write)(_|$)/;

/** Commands that open or look for one thing. What is left is a page that fills itself. */
const OPENS = /^(get_(document|messages|person)|open|preview|read|search|find|view)(_|$)/;
const FILLS = /_(status|state|settings?|prefs|count|info|if_due)$/;

let send: ((notes: PageNote[]) => Promise<unknown>) | null = null;
let waiting: PageNote[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let screen = "";
let inAMod = false;
/** Whether the person said yes to recording what they do. */
let acting = false;
let pressedAt = -Infinity;
/** Whether a call was already put down to the last press. */
let taken = false;
let touchedAt = 0;
let inUse = 0;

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
  const next = mod === null ? view : mod.startsWith("atlas.") ? mod : "mod";
  if (next === screen) return;
  writeTime();
  screen = next;
  inAMod = mod !== null;
  if (acting) callDid("open_tab", 0);
}

/** The person's answer on recording what they do. Only the main window is told it. */
export function recordActions(on: boolean): void {
  acting = on;
  inUse = 0;
}

function writeTime(): void {
  const ms = Math.round(inUse);
  inUse = 0;
  if (ms >= TICK_MS && screen) note({ kind: "time", what: screen, ms });
}

/** A call begins. `true` when it is what the person just pressed something for: whatever changes something,
 *  and the first that opens something. */
export function callBegins(cmd: string): boolean {
  if (!acting || performance.now() - pressedAt > FROM_A_PRESS_MS) return false;
  if (/own_record|^record_/.test(cmd) || FILLS.test(cmd)) return false;
  if (!CHANGES.test(cmd) && (taken || !OPENS.test(cmd))) return false;
  taken = true;
  return true;
}

export function callDid(cmd: string, ms: number): void {
  note({ kind: "did", what: cmd, ms: Math.min(Math.round(ms), TIME_AFTER_MS) });
}

/** Presses and other signs of somebody there. Their time is all that is kept of them. */
function watchThePerson(): void {
  const press = () => {
    pressedAt = performance.now();
    taken = false;
  };
  const touch = () => (touchedAt = performance.now());
  const all = { capture: true, passive: true };
  window.addEventListener("pointerup", press, all);
  window.addEventListener("drop", press, all);
  window.addEventListener(
    "keydown",
    (e) => {
      touch();
      const typing =
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.target.tagName));
      const presses = typing ? e.key === "Enter" : PRESSES.test(e.key);
      if (!e.repeat && (presses || e.ctrlKey || e.metaKey)) press();
    },
    all,
  );
  for (const sign of ["pointermove", "pointerdown", "wheel"]) {
    window.addEventListener(sign, touch, all);
  }
}

/** The clock went on by `ms` with this window in sight. */
function countTime(ms: number): void {
  if (!acting || !document.hasFocus()) return;
  if (performance.now() - touchedAt > (inAMod ? AWAY_IN_A_MOD_MS : AWAY_MS)) return;
  inUse += ms;
  if (inUse >= TIME_AFTER_MS) writeTime();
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
  window.addEventListener("pagehide", () => {
    writeTime();
    handOver();
  });
  watchThePerson();

  let last = performance.now();
  let hidden = document.hidden;
  document.addEventListener("visibilitychange", () => {
    // A window nobody sees has a slow clock on purpose.
    hidden = true;
  });
  setInterval(() => {
    const now = performance.now();
    const went = now - last;
    const late = went - TICK_MS;
    last = now;
    const seen = !hidden && !document.hidden;
    hidden = document.hidden;
    if (seen && late > FROZE_MS && late < ASLEEP_MS) {
      note({ kind: "froze", what: "window", ms: Math.round(late) });
    }
    if (seen && late < ASLEEP_MS) countTime(went);
  }, TICK_MS);
}
