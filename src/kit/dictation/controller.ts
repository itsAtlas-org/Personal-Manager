// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Speaking into a text box, from the press to the last word (#1268). Rust has the microphone and the
// words; this decides when to begin and end, and writes what comes into the box. One at a time.
//
// It runs in PM's own windows and in the page of a mod that may have words (#1268). What differs is only
// how Rust is asked, which is the `Voice` it is made with: PM's commands there, the bridge here (modVoice.ts).
//
// Three ways it ends. **Stop** (the button, the shortcut, Escape, Enter, another window in front) closes
// the microphone and still writes the last words. **Leave** closes it and writes nothing more: the user
// went on by hand, typing or pressing somewhere else, and words that land there later would be in the way.
// And Rust ends it by itself, after a minute without a word or when something is wrong.
//
// Where a company gives the words only after the end, leaving would lose all that was said. So they are
// still fetched, and shown beside the page to copy when the box is no longer the one the cursor is in. And
// where the company couldn't be reached Rust keeps the sound, until the user has tried again or lets it go.
// When a mod's page is gone with its box, PM's own page takes over what is still to come (`Dictation.late`).

import type { DictationBegun, DictationEvent } from "../../lib/types";
import { fieldOf, toSelectionEnd, Writer, type Field } from "./field";

/** How Rust is asked. */
export interface Voice {
  /** Open the microphone. Every event of it goes to `on`, before the answer as well. */
  start(on: (event: DictationEvent) => void): Promise<DictationBegun>;
  /** Ask again for the words of what the one with that number couldn't send. */
  retry(id: number, on: (event: DictationEvent) => void): Promise<DictationBegun>;
  /** Close the microphone. The last words still come. */
  stop(id: number): Promise<unknown>;
  /** Close it, and forget what hasn't come. */
  drop(id: number): Promise<unknown>;
}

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

/** What one window has: what is shown, and the one that runs. */
class Board {
  state: DictationState = { now: null, trouble: null, words: null, unsent: null };
  /** The one that runs, apart from what is shown: whatever comes for another one is late. */
  running: Session | null = null;
  readonly listeners = new Set<() => void>();

  constructor(readonly voice: Voice) {}

  set(next: Partial<DictationState>): void {
    this.state = { ...this.state, ...next };
    this.listeners.forEach((l) => l());
  }

  change(next: Partial<Dictating>): void {
    if (this.state.now) this.set({ now: { ...this.state.now, ...next } });
  }
}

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
  /** Words went into the box while the keyboard was somewhere else. */
  private unseen = false;

  /** `late` is the number of the one whose sound is tried again, without the microphone. */
  constructor(
    private readonly board: Board,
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
    const { board, late } = this;
    try {
      const on = (event: DictationEvent) => this.on(event);
      const begun = late === null ? board.voice.start(on) : board.voice.retry(late, on);
      const { id, company, live } = await begun;
      this.id = id;
      this.live = live;
      if (board.running === this) board.change({ company, live });
    } catch (e) {
      this.over(String(e), late);
      return;
    }
    // Ended before Rust had given it a number.
    if (this.asked) this.tell(this.asked);
  }

  /** Go on with the one Rust has under this number, which is at its last words. */
  takeOver(id: number): void {
    this.id = id;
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
    else this.board.change({ phase: "ending", level: 0 });
  }

  private tell(how: "stop" | "drop"): void {
    if (this.id === null) return;
    // It may have ended by itself in the meantime.
    void this.board.voice[how](this.id).catch(() => {});
  }

  on(event: DictationEvent): void {
    const { board } = this;
    if (board.running !== this) return;
    // Its box was taken off the page with the cursor in it, which WebKit says to nobody.
    if (!this.field.isConnected && !this.asked) this.leave();
    if (board.running !== this) return;
    switch (event.kind) {
      case "open":
        if (!this.asked) board.change({ phase: "listening" });
        break;
      case "level":
        if (event.level > HEARD) this.heard = true;
        if (!this.asked) {
          board.change({ level: event.level, ...(this.heard && { hint: null }) });
        }
        this.stayInFront();
        break;
      case "nothing":
        board.change({ hint: event.hint });
        break;
      case "words":
        this.heard = true;
        if (this.live) {
          if (!this.type(event.done, event.text)) this.end("drop");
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

  private type(done: string[], text: string): boolean {
    if (!this.writer.take(done, text)) return false;
    if (!document.hasFocus()) this.unseen = true;
    return true;
  }

  /** Words that come after the end: into the box while it is still the one, or kept. */
  private put(done: string[]): void {
    const here = fieldOf(document.activeElement) === this.field;
    if (here && this.kept.length === 0) {
      // What was typed or selected in the meantime stays, and the words come after it.
      if (this.left) toSelectionEnd(this.field);
      if (!this.writer.wrote) this.writer = new Writer(this.field);
      if (this.type(done, "")) return;
    }
    this.kept.push(...done);
  }

  private over(why: string | null, again: number | null = null): void {
    const { board } = this;
    if (board.running !== this) return;
    board.running = null;
    const unsent = again === null ? null : { id: again, why: why ?? "", field: this.field };
    // Beside whatever still waits to be copied from an earlier one.
    const words = [board.state.words, this.kept.join(" ")].filter(Boolean).join("\n");
    board.set({ now: null, trouble: unsent ? null : why, words: words || null, unsent });
    // A box that saves when it is left was left before these words came, so it is left once more.
    if (this.unseen && !document.hasFocus()) {
      this.field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    }
  }
}

/** Where the last words go of one whose page is gone. */
export interface Late {
  /** Something is still to come. */
  begin(): void;
  hear(event: DictationEvent): void;
}

/** Everything the microphone's host (DictationHost.tsx) asks of it. */
export class Dictation {
  private readonly board: Board;

  constructor(voice: Voice) {
    this.board = new Board(voice);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.board.listeners.add(listener);
    return () => this.board.listeners.delete(listener);
  };
  readonly state = (): DictationState => this.board.state;

  readonly isOn = (): boolean => this.board.running !== null;

  /** Any sound yet? Until then the system may be asking the user whether PM may use the microphone. */
  readonly hasHeard = (): boolean => this.board.running?.heard ?? false;

  readonly field = (): Field | null => this.board.state.now?.field ?? null;

  readonly start = (field: Field): void => {
    if (this.board.running) return;
    // Rust lets go of what couldn't be sent, too.
    this.board.set({
      now: { field, phase: "opening", level: 0, hint: null, company: null, live: true },
      trouble: null,
      unsent: null,
    });
    this.go(new Session(this.board, field));
  };

  /** Try once more to get the words of what couldn't be sent. */
  readonly again = (): void => {
    const { unsent } = this.board.state;
    if (this.board.running || !unsent) return;
    const { id, field } = unsent;
    this.board.set({
      now: { field, phase: "ending", level: 0, hint: null, company: null, live: false },
      unsent: null,
    });
    this.go(new Session(this.board, field, id));
  };

  private go(session: Session): void {
    this.board.running = session;
    void session.start();
  }

  /** Take over the one with number `id`, whose box went away with the page it was in: a mod's tab that the
   *  user left while `company` was writing it down. What comes is shown here to copy, and what can't be sent
   *  can be tried again here. */
  readonly late = (id: number, company: string | null): Late => {
    const { board } = this;
    let session: Session | null = null;
    let over = false;
    const begin = () => {
      if (session || over || board.running) return;
      // Nobody's box: whatever comes doesn't go into it.
      const field = document.createElement("textarea");
      session = new Session(board, field, id);
      session.takeOver(id);
      board.running = session;
      board.set({
        now: { field, phase: "ending", level: 0, hint: null, company, live: false },
        trouble: null,
        unsent: null,
      });
    };
    const hear = (event: DictationEvent) => {
      begin();
      session?.on(event);
      over ||= event.kind === "over";
    };
    return { begin, hear };
  };

  /** The user doesn't want what couldn't be sent. */
  readonly giveUp = (): void => {
    const { unsent } = this.board.state;
    if (!unsent) return;
    void this.board.voice.drop(unsent.id).catch(() => {});
    this.board.set({ unsent: null });
  };

  readonly stop = (): void => this.board.running?.end("stop");
  readonly leave = (): void => this.board.running?.leave();

  /** The switch went off, PM locked, or the window is closing: nothing is wanted any more. */
  readonly drop = (): void => {
    this.board.running?.end("drop");
    this.giveUp();
    this.putAway();
  };

  /** Take down the line that says why the last one ended. */
  readonly dismiss = (): void => {
    if (this.board.state.trouble !== null) this.board.set({ trouble: null });
  };

  /** The user has the words that couldn't go into their box. */
  readonly putAway = (): void => this.board.set({ words: null });
}
