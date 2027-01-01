// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One turn of each side in a talk: an Ear listens until the person is done, a Mouth reads sentences aloud.
// Both hide that Rust answers with a number first and that its events may come before that.

import { joined } from "../../kit/dictation/field";
import type { DictationBegun, DictationEvent, SpeakingBegun, SpeakingEvent, Tone } from "../types";

/** How Rust is asked. */
export interface Engine {
  /** Open the microphone for one turn. It ends by itself when the person is done. `begins`: it is the first of
   *  a talk, which ends one in another window. */
  listen(on: (event: DictationEvent) => void, begins: boolean): Promise<DictationBegun>;
  /** The person says that they are done. The last words still come. */
  done(id: number): Promise<unknown>;
  /** Close it, and forget what was said. */
  drop(id: number): Promise<unknown>;
  /** Get ready to read aloud. */
  voice(on: (event: SpeakingEvent) => void): Promise<SpeakingBegun>;
  /** One more sentence, in `tone` where the voice can. */
  speak(id: number, sentence: string, tone: Tone | null): Promise<unknown>;
  /** No more sentences come. */
  endSpeaking(id: number): Promise<unknown>;
  /** Be quiet, now. */
  hush(id: number): Promise<unknown>;
}

/** What nobody waits for: the next event, or the next turn, says how it went. */
const forget = (asked: Promise<unknown>) => void asked.catch(() => {});

/** Somebody speaks when it is so much louder than the room, of the 0 to 1 that Rust tells. The room may get
 *  louder, so what counts as quiet follows it. The same as `speech/pauses.rs`. */
const LOUDER = 0.22;
const FOLLOWS = 0.002;
/** So many times in a row of a tenth of a second are a word, and not a key or a chair. */
const A_WORD = 3;
/** So long after the last sound somebody may still be speaking: words come later than the sound. */
const STILL = 1_500;

/** How a turn of the person ended: what they said, and why when it wasn't that they were done. */
export interface Heard {
  text: string;
  why: string | null;
}

export class Ear {
  /** The company that hears it, or null while it stays on this computer. */
  company: string | null = null;
  /** Words come while somebody speaks, and not only at the end. */
  live = true;
  /** Whether only the person's own voice is among the words. Null until PM has said so. */
  checked: boolean | null = null;
  /** The person has said by hand that the words are theirs ({@link theyAreMine}). */
  byHand = false;
  /** The microphone is open. */
  isOpen = false;
  isOver = false;
  readonly over: Promise<Heard>;
  private end!: (heard: Heard) => void;
  private id: number | null = null;
  private said: { text: string; mine: boolean }[] = [];
  private now = "";
  /** What is being said, and nobody has told yet whose voice it is. */
  private unsure = "";
  /** How loud the room is, how often somebody was louder, and when that was last. */
  private room = 1;
  private loud = 0;
  private soundAt = -Infinity;

  constructor(
    private readonly engine: Engine,
    private readonly on: (ear: Ear, event: DictationEvent) => void,
    begins = false,
  ) {
    this.over = new Promise((end) => {
      this.end = end;
    });
    engine
      .listen((event) => this.hear(event), begins)
      .then(
        ({ id, company, live, checked }) => {
          this.id = id;
          this.company = company;
          this.live = live;
          this.checked = checked;
          if (this.isOver) forget(engine.drop(id));
          else if (this.byHand) this.done();
        },
        (e: unknown) => this.finish(String(e)),
      );
  }

  /** The words so far, and those that are being said. */
  get text(): string {
    return joined([this.mine, this.unsure].filter(Boolean));
  }

  private get mine(): string {
    const mine = this.said.filter((one) => one.mine).map((one) => one.text);
    return joined([...mine, this.now].filter(Boolean));
  }

  /** What sounded like somebody else in this turn. */
  get others(): string[] {
    return this.said.filter((one) => !one.mine).map((one) => one.text);
  }

  /** It was the person, and `before` was too, which an earlier turn left out. That is all they wanted to say. */
  theyAreMine(before: string[]) {
    this.said = [...before, ...this.said.map((one) => one.text)].map((text) => ({
      text,
      mine: true,
    }));
    this.byHand = true;
    this.done();
  }

  /** Only the newest so many: what can't be seen any more isn't sent with the rest. */
  keepOthers(most: number) {
    const gone = this.others.length - most;
    let n = 0;
    this.said = this.said.filter((one) => one.mine || n++ >= gone);
  }

  /** It was somebody else. */
  theyAreNot() {
    this.said = this.said.filter((one) => one.mine);
  }

  /** Somebody has said something in this turn, whether or not its words are there yet. */
  get hasSpoken(): boolean {
    return this.text !== "" || this.loud >= A_WORD;
  }

  /** They may be in the middle of it. Without words that come meanwhile nobody knows before the end. */
  get isSpeaking(): boolean {
    if (this.isOver) return false;
    if (this.text !== "" || (!this.live && this.hasSpoken)) return true;
    return Date.now() - this.soundAt < STILL;
  }

  /** They are done, and say so themselves. */
  done() {
    if (this.id !== null && !this.isOver) forget(this.engine.done(this.id));
  }

  /** Listen no more, and forget what was said. */
  drop() {
    if (this.isOver) return;
    if (this.id !== null) forget(this.engine.drop(this.id));
    this.said = [];
    this.now = "";
    this.unsure = "";
    this.finish(null);
  }

  private hear(event: DictationEvent) {
    if (this.isOver) return;
    if (event.kind === "open") this.isOpen = true;
    if (event.kind === "level") this.listenFor(event.level);
    if (event.kind === "words") {
      this.said.push(...event.done.map((text) => ({ text, mine: true })));
      this.now = event.text;
    }
    if (event.kind === "another") this.said.push({ text: event.text, mine: false });
    if (event.kind === "saying") this.unsure = event.text;
    if (event.kind === "over") this.finish(event.why);
    else this.on(this, event);
  }

  private listenFor(level: number) {
    this.room = Math.min(this.room + FOLLOWS, level);
    if (level <= this.room + LOUDER) return;
    this.loud += 1;
    this.soundAt = Date.now();
  }

  private finish(why: string | null) {
    if (this.isOver) return;
    this.isOver = true;
    this.unsure = "";
    this.end({ text: this.text, why });
  }
}

export class Mouth {
  /** The company that is sent the words, or null while they stay on this computer. */
  company: string | null = null;
  /** Something was heard of it. */
  began = false;
  /** How many sentences it was given. */
  given = 0;
  isOver = false;
  /** It was told to be quiet before all was heard. */
  wasCut = false;
  /** Why it couldn't go on, or null when everything was heard or it was told to be quiet. */
  readonly over: Promise<string | null>;
  private end!: (why: string | null) => void;
  private asked = false;
  private ended = false;
  private id: number | null = null;
  private waiting: [string, Tone | null][] = [];

  constructor(
    private readonly engine: Engine,
    private readonly onSaying: (mouth: Mouth) => void,
  ) {
    this.over = new Promise((end) => {
      this.end = end;
    });
  }

  say(sentence: string, tone: Tone | null = null) {
    if (this.isOver || this.ended) return;
    this.given += 1;
    if (this.id !== null) return forget(this.engine.speak(this.id, sentence, tone));
    this.waiting.push([sentence, tone]);
    this.prepare();
  }

  /** Get the voice ready, so that the first sentence doesn't wait for it. */
  prepare() {
    if (this.asked || this.isOver || this.ended) return;
    this.asked = true;
    this.engine
      .voice((event) => this.hear(event))
      .then(
        ({ id, company }) => {
          this.id = id;
          this.company = company;
          if (this.isOver) return forget(this.engine.hush(id));
          this.waiting.forEach((waiting) => forget(this.engine.speak(id, ...waiting)));
          this.waiting = [];
          if (this.ended) forget(this.engine.endSpeaking(id));
        },
        (e: unknown) => this.finish(String(e)),
      );
  }

  /** That was all: it is over once everything was heard. */
  close() {
    if (this.ended) return;
    this.ended = true;
    if (this.isOver) return;
    if (this.given === 0) {
      if (this.id !== null) forget(this.engine.hush(this.id));
      this.finish(null);
    } else if (this.id !== null) forget(this.engine.endSpeaking(this.id));
  }

  /** Be quiet, now. */
  hush() {
    this.wasCut ||= !this.isOver;
    if (this.isOver) return;
    if (this.id !== null) forget(this.engine.hush(this.id));
    this.finish(null);
  }

  private hear(event: SpeakingEvent) {
    if (this.isOver) return;
    if (event.kind === "over") return this.finish(event.why);
    this.began = true;
    this.onSaying(this);
  }

  private finish(why: string | null) {
    if (this.isOver) return;
    this.isOver = true;
    this.end(why);
  }
}
