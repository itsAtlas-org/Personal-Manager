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
//
// When the user wants what they say tidied up, a model does that once the last words are in the box, and the
// clean text takes their place. What was said is a press away until the user is in another box. Going on by
// hand meanwhile keeps the words as they are.
//
// Where the user wants only their own voice written down, PM can't tell before a passage is over whose it is. Until
// then it is shown beside the box and not in it, and it isn't lost when the user goes on by hand meanwhile. What
// sounded like somebody else is shown beside the page, and "That was me" puts it into the box after all.

import type { DictationBegun, DictationEvent } from "../../lib/types";
import { fieldOf, joined, toSelectionEnd, Writer, type Field } from "./field";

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
  /** The page shows who reads the words to tidy them up: they may go there now. */
  tidy(id: number): Promise<unknown>;
}

export interface Dictating {
  field: Field;
  /** `opening` until the microphone is open, `ending` while the last words are worked out, `tidying` while a
   *  model makes a clean text of them. */
  phase: "opening" | "listening" | "ending" | "tidying";
  /** How loud it is, from 0 to 1. */
  level: number;
  /** Nothing at all comes from the microphone: what to do about it. */
  hint: string | null;
  /** The company that hears it, or reads it to tidy it up. Null when it stays on this computer. */
  company: string | null;
  /** Whether words come while the user speaks. */
  live: boolean;
  /** What is being said, and isn't in the box before PM knows whose voice it is. */
  saying: string;
}

export interface DictationState {
  now: Dictating | null;
  /** Why the last one ended, when it wasn't the user's doing. */
  trouble: string | null;
  /** What was said, when it couldn't go into its box. */
  words: string | null;
  /** What was said and couldn't be sent, by its number, and why. The sound is in Rust. */
  unsent: { id: number; why: string; field: Field } | null;
  /** What was said was tidied up. The user may want it as they said it. */
  tidied: Writer | null;
  /** What isn't in the box, because it sounded like somebody else. */
  others: Others | null;
}

interface Others {
  texts: string[];
  field: Field;
  /** PM couldn't tell whose voice it was: it broke off before that. */
  unsure: boolean;
}

const NOTHING: DictationState = {
  now: null,
  trouble: null,
  words: null,
  unsent: null,
  tidied: null,
  others: null,
};

/** Below this it is the room, or a microphone that isn't open yet. */
const HEARD = 0.02;
/** This long behind another window, once anything was heard. Shorter is the way back to PM after the
 *  system's question whether it may use the microphone. */
const AWAY_MS = 1000;

/** Whether the cursor is in `field`. */
const isIn = (field: Field): boolean => fieldOf(document.activeElement) === field;

/** What one window has: what is shown, and the one that runs. */
class Board {
  state = NOTHING;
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

  leftOut(text: string, field: Field, unsure = false): void {
    const { texts = [], unsure: before = true } = this.state.others ?? {};
    this.set({ others: { texts: [...texts, text], field, unsure: unsure && before } });
  }
}

const now = (field: Field, more: Partial<Dictating>): Dictating => ({
  field,
  phase: "opening",
  level: 0,
  hint: null,
  company: null,
  live: true,
  saying: "",
  ...more,
});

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
  /** Only the user's own voice goes into the box. */
  private checked = false;
  /** The words are all in the box, and a model tidies them up. */
  tidying = false;
  private tidied = false;
  /** Said, but not in the box. */
  private kept: string[] = [];
  /** What is being said now, and nobody has told whose voice it is. */
  private saying = "";
  /** More is in the box than Rust has given for it, so a clean text of that would take the rest away. */
  private mixed = false;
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
      const { id, company, live, checked } = await begun;
      this.id = id;
      this.live = live;
      this.checked = checked;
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
    const toCome = this.live ? this.saying !== "" : this.heard;
    this.end(toCome && !this.tidying ? "stop" : "drop");
  }

  end(how: "stop" | "drop"): void {
    if (this.asked === "drop" || this.asked === how) return;
    // The microphone is closed by then, and the last words are out.
    if (how === "stop" && this.tidying) return;
    this.asked = how;
    if (this.id !== null) this.tell(how);
    if (how === "drop") {
      if (this.tidying) this.finish();
      this.over(null);
    } else this.board.change({ phase: "ending", level: 0 });
  }

  /** The words in the box are all there will be. */
  private finish(): void {
    // Whatever is typed goes into the box the user is in, and that may be another one.
    if (isIn(this.field) && this.kept.length === 0) this.writer.end();
  }

  private tell(how: "stop" | "drop" | "tidy"): void {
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
        if (!this.live || this.checked) this.put(event.done);
        else if (!this.type(event.done, event.text)) this.end("drop");
        break;
      case "saying":
        this.heard = true;
        this.saying = event.text;
        board.change({ saying: event.text });
        break;
      case "another":
        board.leftOut(event.text, this.field);
        break;
      case "tidying":
        this.tidying = true;
        // The user has gone on since, or is in another box: what was said stays as it is, and goes nowhere.
        if (this.left || this.mixed || this.kept.length > 0 || !isIn(this.field)) this.end("drop");
        else {
          board.change({ phase: "tidying", level: 0, company: event.sent_to });
          // Rust waits for this before it asks anybody.
          this.tell("tidy");
        }
        break;
      case "tidied":
        this.tidied = isIn(this.field) && this.writer.tidy(event.text);
        if (this.tidied && !document.hasFocus()) this.unseen = true;
        break;
      case "over":
        this.finish();
        // It broke off in the middle. What can be tried again comes back with that.
        if (this.saying && event.again === null) board.leftOut(this.saying, this.field, true);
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

  /** It was the user after all. */
  putBack(texts: string[]): void {
    this.mixed = true;
    this.put(texts);
  }

  /** Words that may come after the end: into the box while it is still the one, or kept. */
  private put(done: string[]): void {
    if (done.length === 0) return;
    if (isIn(this.field) && this.kept.length === 0) {
      // What was typed or selected in the meantime stays, and the words come after it.
      if (this.left) toSelectionEnd(this.field);
      if (!this.writer.wrote) this.writer = new Writer(this.field);
      if (this.type(done, "")) return;
    }
    this.kept.push(...done);
    // It is open still, and the box takes no more.
    if (this.live) this.end("stop");
  }

  private over(why: string | null, again: number | null = null): void {
    const { board } = this;
    if (board.running !== this) return;
    board.running = null;
    const unsent = again === null ? null : { id: again, why: why ?? "", field: this.field };
    // Beside whatever still waits to be copied from an earlier one.
    const words = [board.state.words, joined(this.kept)].filter(Boolean).join("\n");
    const tidied = this.tidied ? this.writer : null;
    board.set({ now: null, trouble: unsent ? null : why, words: words || null, unsent, tidied });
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

  /** The microphone is closed and the words are in the box. */
  readonly isTidying = (): boolean => this.board.running?.tidying ?? false;

  readonly field = (): Field | null => this.board.state.now?.field ?? null;

  readonly start = (field: Field): void => {
    // Whoever speaks again doesn't wait for the last one to be tidied up.
    if (this.isTidying()) this.leave();
    if (this.board.running) return;
    // Rust lets go of what couldn't be sent, too.
    this.board.set({
      now: now(field, {}),
      trouble: null,
      unsent: null,
      tidied: null,
      others: null,
    });
    this.go(new Session(this.board, field));
  };

  /** Try once more to get the words of what couldn't be sent. */
  readonly again = (): void => {
    const { unsent } = this.board.state;
    if (this.board.running || !unsent) return;
    const { id, field } = unsent;
    this.board.set({
      now: now(field, { phase: "ending", live: false }),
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
        now: now(field, { phase: "ending", company, live: false }),
        trouble: null,
        unsent: null,
      });
    };
    const hear = (event: DictationEvent) => {
      // That page may be there still, and only not know how to show this.
      if (event.kind === "another") {
        return board.leftOut(event.text, document.createElement("textarea"));
      }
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
    this.leaveOut();
  };

  /** What sounded like somebody else was the user: it goes into the box, or beside the page when the cursor
   *  isn't there any more. */
  readonly thatWasMe = (): void => {
    const { others } = this.board.state;
    if (!others) return;
    this.leaveOut();
    // The clean text would take it away again.
    if (this.isTidying()) this.leave();
    if (this.board.running) return this.board.running.putBack(others.texts);
    this.keep();
    if (isIn(others.field)) {
      toSelectionEnd(others.field);
      const writer = new Writer(others.field);
      if (writer.take(others.texts, "")) return writer.end();
    }
    const words = [this.board.state.words, joined(others.texts)].filter(Boolean).join("\n");
    this.board.set({ words });
  };

  /** It was somebody else. */
  readonly leaveOut = (): void => {
    if (this.board.state.others) this.board.set({ others: null });
  };

  /** Whether undoing, in the box the user is in, means {@link untidy}: the clean text is the last thing that
   *  went into it. */
  readonly undoes = (): boolean => {
    const { tidied } = this.board.state;
    return tidied !== null && isIn(tidied.field) && tidied.isLatest;
  };

  /** The box's own undo may do the same, and then there is nothing to go back to. */
  readonly look = (): void => {
    if (this.board.state.tidied?.isUndone) this.keep();
  };

  /** The clean text is fine. */
  readonly keep = (): void => {
    if (this.board.state.tidied) this.board.set({ tidied: null });
  };

  /** Take down the line that says why the last one ended, or that it was tidied up. */
  readonly dismiss = (): void => {
    if (this.board.state.trouble !== null) this.board.set({ trouble: null });
    this.keep();
  };

  /** What was said, as it was said: in the box, or beside the page when it can't go there any more. */
  readonly untidy = (): void => {
    const { tidied, words } = this.board.state;
    if (!tidied) return;
    const said = isIn(tidied.field) && tidied.untidy() ? [] : [tidied.asSpoken];
    this.board.set({ tidied: null, words: [words, ...said].filter(Boolean).join("\n") || null });
  };

  /** The user has the words that couldn't go into their box. */
  readonly putAway = (): void => this.board.set({ words: null });
}
