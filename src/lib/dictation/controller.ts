// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Speaking into a text box, from the press to the last word (#1268). Rust has the microphone and the
// words; this decides when to begin and end, and writes what comes into the box. One at a time.
//
// Three ways it ends. **Stop** (the button, the shortcut, Escape, Enter, another window in front) closes
// the microphone and still writes the last words. **Leave** closes it and writes nothing more: the user
// went on by hand, typing or pressing somewhere else, and words that land there later would be in the way.
// And Rust ends it by itself, after a minute without a word or when something is wrong.
//
// Where a company gives the words only after the end, leaving would lose all that was said. So they are
// still fetched, and shown beside the page to copy when the box is no longer the one the cursor is in. And
// where the company couldn't be reached Rust keeps the sound, until the user has tried again or lets it go.

import { useSyncExternalStore } from "react";

import { dropDictation, retryDictation, startDictation, stopDictation } from "../ipc";
import type { DictationEvent } from "../types";
import { fieldOf, toSelectionEnd, Writer, type Field } from "./field";

export interface Dictating {
  field: Field;
  /** `opening` until the microphone is open, `ending` while the last words are worked out. */
  phase: "opening" | "listening" | "ending";
  /** How loud it is, from 0 to 1. */
  level: number;
  /** Nothing at all comes from the microphone: what to do about it. */
  hint: string | null;
  /** The company that hears it, or null when it stays on this computer. */
  company: string | null;
  /** Whether words come while the user speaks. */
  live: boolean;
}

export interface DictationState {
  now: Dictating | null;
  /** Why the last one ended, when it wasn't the user's doing. */
  trouble: string | null;
  /** What was said, when it couldn't go into its box. */
  words: string | null;
  /** What was said and couldn't be sent, by its number, and why. The sound is in Rust. */
  unsent: { id: number; why: string; field: Field } | null;
}

/** Below this it is the room, or a microphone that isn't open yet. */
const HEARD = 0.02;
/** This long behind another window, once anything was heard. Shorter is the way back to PM after the
 *  system's question whether it may use the microphone. */
const AWAY_MS = 1000;

let state: DictationState = { now: null, trouble: null, words: null, unsent: null };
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
  /** The user went on by hand. */
  private left = false;
  private writer: Writer;
  private live = true;
  /** Said, but not in the box. */
  private kept: string[] = [];

  /** `late` is the number of the one whose sound is tried again, without the microphone. */
  constructor(
    private readonly field: Field,
    private readonly late: number | null = null,
  ) {
    this.writer = new Writer(field);
    if (late === null) return;
    this.asked = "stop";
    this.heard = true;
    this.live = false;
  }

  async start(): Promise<void> {
    try {
      const on = (event: DictationEvent) => this.on(event);
      const begun = this.late === null ? startDictation(on) : retryDictation(this.late, on);
      const { id, company, live } = await begun;
      this.id = id;
      this.live = live;
      if (running === this) change({ company, live });
    } catch (e) {
      this.over(String(e), this.late);
      return;
    }
    // Ended before Rust had given it a number.
    if (this.asked) this.tell(this.asked);
  }

  /** The user went on by hand. */
  leave(): void {
    this.left = true;
    this.end(this.live || !this.heard ? "drop" : "stop");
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
    if (!this.field.isConnected && !this.asked) this.leave();
    if (running !== this) return;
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
        if (this.live) {
          if (!this.writer.take(event.done, event.text)) this.end("drop");
        } else this.put(event.done);
        break;
      case "over":
        if (this.kept.length === 0) this.writer.end();
        this.over(event.why, event.again);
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

  /** Words that come after the end: into the box while it is still the one, or kept. */
  private put(done: string[]): void {
    const here = fieldOf(document.activeElement) === this.field;
    if (here && this.kept.length === 0) {
      // What was typed or selected in the meantime stays, and the words come after it.
      if (this.left) toSelectionEnd(this.field);
      if (!this.writer.wrote) this.writer = new Writer(this.field);
      if (this.writer.take(done, "")) return;
    }
    this.kept.push(...done);
  }

  private over(why: string | null, again: number | null = null): void {
    if (running !== this) return;
    running = null;
    const unsent = again === null ? null : { id: again, why: why ?? "", field: this.field };
    // Beside whatever still waits to be copied from an earlier one.
    const words = [state.words, this.kept.join(" ")].filter(Boolean).join("\n");
    set({ now: null, trouble: unsent ? null : why, words: words || null, unsent });
  }
}

export const dictation = {
  isOn: () => running !== null,

  /** Any sound yet? Until then the system may be asking the user whether PM may use the microphone. */
  hasHeard: () => running?.heard ?? false,

  field: () => state.now?.field ?? null,

  start(field: Field): void {
    if (running) return;
    // Rust lets go of what couldn't be sent, too.
    set({
      now: { field, phase: "opening", level: 0, hint: null, company: null, live: true },
      trouble: null,
      unsent: null,
    });
    running = new Session(field);
    void running.start();
  },

  /** Try once more to get the words of what couldn't be sent. */
  again(): void {
    const { unsent } = state;
    if (running || !unsent) return;
    const { id, field } = unsent;
    set({
      now: { field, phase: "ending", level: 0, hint: null, company: null, live: false },
      unsent: null,
    });
    running = new Session(field, id);
    void running.start();
  },

  /** The user doesn't want what couldn't be sent. */
  giveUp(): void {
    if (!state.unsent) return;
    void dropDictation(state.unsent.id).catch(() => {});
    set({ unsent: null });
  },

  stop: () => running?.end("stop"),
  leave: () => running?.leave(),
  /** The switch went off, PM locked, or the window is closing: nothing is wanted any more. */
  drop(): void {
    running?.end("drop");
    dictation.giveUp();
    dictation.putAway();
  },

  /** Take down the line that says why the last one ended. */
  dismiss(): void {
    if (state.trouble !== null) set({ trouble: null });
  },

  /** The user has the words that couldn't go into their box. */
  putAway: () => set({ words: null }),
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
