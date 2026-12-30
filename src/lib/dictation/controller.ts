// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Speaking into a text box, from the press to the last word (#1268). Rust has the microphone and the
// words; this decides when to begin and end, and writes what comes into the box. One at a time.
//
// Three ways it ends. **Stop** (the button, the shortcut, Escape, Enter, another window in front) closes
// the microphone and still writes the last words. **Drop** closes it and writes nothing more: the user
// went on by hand, typing or pressing somewhere else, and words that land there later would be in the way.
// And Rust ends it by itself, after a minute without a word or when something is wrong.

import { useSyncExternalStore } from "react";

import { dropDictation, startDictation, stopDictation } from "../ipc";
import type { DictationEvent } from "../types";
import { Writer, type Field } from "./field";

export interface Dictating {
  field: Field;
  /** `opening` until the microphone is open, `ending` while the last words are worked out. */
  phase: "opening" | "listening" | "ending";
  /** How loud it is, from 0 to 1. */
  level: number;
  /** Nothing at all comes from the microphone: what to do about it. */
  hint: string | null;
}

export interface DictationState {
  now: Dictating | null;
  /** Why the last one ended, when it wasn't the user's doing. */
  trouble: string | null;
}

/** Below this it is the room, or a microphone that isn't open yet. */
const HEARD = 0.02;
/** This long behind another window, once anything was heard. Shorter is the way back to PM after the
 *  system's question whether it may use the microphone. */
const AWAY_MS = 1000;

let state: DictationState = { now: null, trouble: null };
const listeners = new Set<() => void>();

const set = (next: Partial<DictationState>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};
const change = (next: Partial<Dictating>) => {
  if (state.now) set({ now: { ...state.now, ...next } });
};

/** The one that runs, apart from what is shown: whatever comes for another one is late. */
let running: Session | null = null;

class Session {
  private id: number | null = null;
  private asked: "stop" | "drop" | null = null;
  /** The user's voice, or any sound, has been heard. */
  heard = false;
  /** Since when PM hasn't been in front. */
  private away: number | null = null;
  private readonly writer: Writer;

  constructor(field: Field) {
    this.writer = new Writer(field);
  }

  async start(): Promise<void> {
    try {
      this.id = await startDictation((event) => this.on(event));
    } catch (e) {
      this.over(String(e));
      return;
    }
    // Ended before Rust had given it a number.
    if (this.asked) this.tell(this.asked);
  }

  end(how: "stop" | "drop"): void {
    if (this.asked === "drop" || this.asked === how) return;
    this.asked = how;
    if (this.id !== null) this.tell(how);
    if (how === "drop") this.over(null);
    else change({ phase: "ending", level: 0 });
  }

  private tell(how: "stop" | "drop"): void {
    if (this.id === null) return;
    // It may have ended by itself in the meantime.
    void (how === "stop" ? stopDictation(this.id) : dropDictation(this.id)).catch(() => {});
  }

  private on(event: DictationEvent): void {
    if (running !== this) return;
    // Its box was taken off the page with the cursor in it, which WebKit says to nobody.
    if (!this.writer.field.isConnected && !this.asked) return this.end("drop");
    switch (event.kind) {
      case "open":
        if (!this.asked) change({ phase: "listening" });
        break;
      case "level":
        if (event.level > HEARD) this.heard = true;
        if (!this.asked) change({ level: event.level, ...(this.heard && { hint: null }) });
        this.stayInFront();
        break;
      case "nothing":
        change({ hint: event.hint });
        break;
      case "words":
        this.heard = true;
        if (!this.writer.take(event.done, event.text)) this.end("drop");
        break;
      case "over":
        this.writer.end();
        this.over(event.why);
        break;
    }
  }

  /** The user can go to another window before the first sound, and that ends nothing yet. PM doesn't
   *  listen behind it. */
  private stayInFront(): void {
    if (!this.heard || document.hasFocus()) this.away = null;
    else if (this.away === null) this.away = Date.now();
    else if (Date.now() - this.away >= AWAY_MS) this.end("stop");
  }

  private over(why: string | null): void {
    if (running !== this) return;
    running = null;
    set({ now: null, trouble: why });
  }
}

export const dictation = {
  isOn: () => running !== null,

  /** Any sound yet? Until then the system may be asking the user whether PM may use the microphone. */
  hasHeard: () => running?.heard ?? false,

  field: () => state.now?.field ?? null,

  start(field: Field): void {
    if (running) return;
    set({ now: { field, phase: "opening", level: 0, hint: null }, trouble: null });
    running = new Session(field);
    void running.start();
  },

  stop: () => running?.end("stop"),
  drop: () => running?.end("drop"),

  /** Take down the line that says why the last one ended. */
  dismiss(): void {
    if (state.trouble !== null) set({ trouble: null });
  },
};

export function useDictation(): DictationState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

// ---- The way to Settings › Voice, from a window that has Settings ------------------------------

let openVoice: (() => void) | null = null;

/** The main window says how its Settings opens on Voice. Returns the way to take that back. */
export function offerVoiceSettings(open: () => void): () => void {
  openVoice = open;
  return () => {
    if (openVoice === open) openVoice = null;
  };
}

export const voiceSettings = (): (() => void) | null => openVoice;
