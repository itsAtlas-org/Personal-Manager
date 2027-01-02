// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A talk with the assistant: the person speaks, and PM answers aloud, in turns. What they say goes into the
// Focus box as if they had typed it, and what comes of it there is read to them (screen.ts), so a talk does
// nothing that the box can't do. A yes counts only for what was read to them to its end.
//
// PM listens until they are done, thinks, speaks, and listens again. While it thinks or speaks the microphone
// is closed, or it would hear itself. Only somebody with headphones is heard meanwhile: then PM stops at their
// first word. Nothing goes on for nobody: a minute of silence pauses it, and so does everything that goes wrong
// with the microphone, or takes it for something else. When only the voice fails, the answer is on the screen
// and the talk goes on.
//
// Where the person wants PM to listen only to them, what sounds like somebody else is in no line. It is on the
// screen until they have sent it after all, or away. A word like "yes" is too short to know a voice by, so then it
// presses nothing: a hand does. And a minute of somebody else is silence too.
//
// What a chat looks up on the web takes its time, so the talk goes on, and the answer is read when it is there
// and nobody is speaking.

import { say } from "../../kit/lib/words";
import type { TalkState, ToneAt } from "../focusTalk";
import { writeTimes } from "../format";
import { joined } from "../../kit/dictation/field";
import type { DictationEvent } from "../types";
import { Ear, Mouth, type Engine } from "./engine";
import { meant } from "./meant";
import { asks, canUndo, isBusy, pressedBy, readOut } from "./screen";
import { Sentences, sentencesOf, type Spoken } from "./sentences";

/** The Focus box, as the talk needs it. */
export interface TalkBox {
  /** Where it is on the page, or null once it is gone. */
  root(): HTMLElement | null;
  /** Place a line as if it had been typed. Resolves when all there is to come of it has come. */
  send(line: string): Promise<void>;
  /** Stop the answer that is being written. */
  stop(): Promise<unknown>;
  /** The assistant's answers (focusTalk.ts). */
  answers: { now(): TalkState; subscribe(reader: () => void): () => void };
}

export interface Talking {
  phase: "opening" | "listening" | "thinking" | "speaking" | "paused";
  /** The microphone is open. With headphones it is while PM thinks and speaks, too. */
  hears: boolean;
  /** The company that hears it meanwhile, or null while it stays on this computer. */
  hearsBy: string | null;
  /** How loud it is, from 0 to 1, while it is open. */
  level: number;
  /** They have said something in this turn. */
  spoke: boolean;
  /** What the person has said so far in this turn. */
  heard: string;
  /** The company that hears them while PM listens, or that speaks for PM. Null while it stays on this
   *  computer. */
  company: string | null;
  /** Why it is paused, when they didn't ask for it. */
  why: string | null;
  /** What is wrong while it goes on: PM can't speak, or nothing comes from the microphone. */
  trouble: string | null;
  /** What sounded like somebody else, and isn't in a line. */
  others: string[];
}

export const START: Talking = {
  phase: "opening",
  hears: false,
  hearsBy: null,
  level: 0,
  spoke: false,
  heard: "",
  company: null,
  why: null,
  trouble: null,
  others: [],
};

/** So many turns in which nothing could be understood, and PM stops trying. */
const EMPTY_MOST = 3;
/** So long only somebody else was heard, in milliseconds. */
const NOT_THEM = 60_000;
/** So much of what somebody else said stays on the screen. The person hardly says so much before they look. */
const OTHERS_MOST = 8;

const newest = ({ exchanges }: Pick<TalkState, "exchanges">) =>
  exchanges.length > 0 ? exchanges[0] : null;

/** How often PM tries to stop an answer that nobody wants any more. */
const TRY_STOP = 150;

const rest = (ms: number) => new Promise<void>((go) => setTimeout(go, ms));

/** What came of a line: something that stays, or nothing that the same line with more words in it couldn't
 *  have in its place. */
type Came = "kept" | "open";

export class Talk {
  private state = START;
  private readonly readers = new Set<() => void>();
  /** Counts the starts and the pauses: what an earlier one still does is late. */
  private round = 0;
  private ear: Ear | null = null;
  private mouth: Mouth | null = null;
  /** The next turn of the person is the first since the talk began, or went on. */
  private begins = true;
  /** PM was interrupted, and was doing that. */
  private cut: "thinking" | "speaking" | null = null;
  /** That nothing comes from the microphone, for as long as nothing does. */
  private silent: string | null = null;
  /** The microphone has given a sound since the talk began, or went on. One that filters noise gives none in
   *  between, and that is no fault. */
  private sounded = false;
  /** Nobody wants the answer that is on its way. */
  private unwanted = false;
  /** The question that is being read out (`asks`), and the one that was last, to its end. */
  private reading: string | null = null;
  private heard: string | null = null;
  /** A line typed in the meantime. */
  private typed: string | null = null;
  /** The line that was answered last. */
  private last = "";
  /** What was looked up and is known: read, or there before the talk began. */
  private known = new Set<string>();
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly engine: Engine,
    private readonly box: TalkBox,
    private readonly options: {
      /** The person wears headphones: PM can listen while it speaks. */
      headphones: boolean;
      /** They said that the talk is over. */
      onBye: () => void;
    },
  ) {}

  readonly now = (): Talking => this.state;
  readonly subscribe = (reader: () => void): (() => void) => {
    this.readers.add(reader);
    return () => void this.readers.delete(reader);
  };

  private set(next: Partial<Talking>) {
    this.state = { ...this.state, ...next };
    this.readers.forEach((r) => r());
  }

  /** Begin. `trouble`: what the person should know before they speak. */
  start(trouble: string | null = null) {
    this.lookedUp().forEach((one) => this.known.add(one.key));
    this.unsubscribe = this.box.answers.subscribe(() => this.look());
    this.set({ trouble });
    void this.run();
  }

  /** Listen no more and say no more, until {@link goOn}. */
  pause(why: string | null = null) {
    this.round += 1;
    this.ear?.drop();
    this.mouth?.hush();
    this.ear = null;
    this.mouth = null;
    const { trouble, others } = this.state;
    this.set({ ...START, phase: "paused", why, trouble: trouble === why ? null : trouble, others });
  }

  goOn() {
    if (this.state.phase !== "paused") return;
    this.set({ ...START, others: this.state.others });
    void this.run();
  }

  /** Don't say the rest of it, and don't write it either. PM listens again. */
  quiet() {
    if (!this.mouth) return;
    this.mouth.hush();
    this.unwanted = true;
    this.stopAnswer();
  }

  /** They are done speaking, and don't wait for PM to notice. */
  done() {
    if (!this.mouth) this.ear?.done();
  }

  /** It is over, and whatever still comes is for nobody. */
  end() {
    this.pause();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** What sounded like somebody else was them: it goes to the assistant now, with what it had of this turn. */
  thatWasMe() {
    const { ear } = this;
    const { others } = this.state;
    if (others.length === 0) return;
    this.set({ others: [] });
    if (!this.mouth && ear?.isOpen && !ear.isOver) {
      ear.theyAreMine(others.slice(0, Math.max(0, others.length - ear.others.length)));
      return this.set({ heard: ear.text });
    }
    ear?.theyAreNot();
    const line = joined(others);
    if (this.take(line)) return;
    this.typed = line;
    this.goOn();
  }

  /** It was somebody else. */
  leaveOut() {
    this.ear?.theyAreNot();
    this.set({ others: [] });
  }

  /** A line typed during the talk is answered aloud too. False when it is paused: then it is only typed. */
  take(line: string): boolean {
    if (this.state.phase === "paused") return false;
    this.typed = line;
    if (this.mouth) this.quiet();
    else this.ear?.drop();
    return true;
  }

  private stopAnswer() {
    if (this.box.answers.now().running !== null) void this.box.stop().catch(() => {});
  }

  private async run() {
    const round = ++this.round;
    const over = () => round !== this.round;
    this.begins = true;
    let empty = 0;
    /** Since when only somebody else was heard. */
    let notThem: number | null = null;
    /** What was cut off while PM thought about it. */
    let unfinished = "";
    for (;;) {
      let line = this.typed;
      this.typed = null;
      // What a hand has written or pressed, or PM wasn't asked to check.
      let sure = line !== null;
      if (line === null && this.news().length > 0 && !this.ear?.isSpeaking) {
        await this.aloud((mouth) => this.tellNews(mouth));
        if (over()) return;
        continue;
      }
      const cut = this.cut;
      if (line === null) {
        const ear = (this.ear ??= this.listen());
        // Until the microphone is open it shows what was on before.
        this.set({
          heard: ear.text,
          spoke: ear.hasSpoken,
          ...(ear.isOpen && { phase: "listening", company: ear.company }),
        });
        const { text, why } = await ear.over;
        if (over()) return;
        if (this.ear === ear) this.ear = null;
        // Half a sentence, when somebody took the microphone or it is gone.
        if (why && !(text && ear.byHand)) return this.pause(why);
        sure = ear.byHand || ear.checked === false;
        if (text) line = text;
        else if (this.typed === null && ear.others.length > 0) {
          notThem ??= Date.now();
          if (Date.now() - notThem >= NOT_THEM) {
            return this.pause(
              say("PM stopped listening: for a minute it heard only somebody else."),
            );
          }
        } else if (this.typed === null && this.news().length === 0 && ++empty >= EMPTY_MOST) {
          return this.pause(say("PM didn't understand anything. Is the right microphone chosen?"));
        }
      }
      this.cut = null;
      if (line === null) continue;
      empty = 0;
      notThem = null;
      if (unfinished) line = joined([unfinished, line]);
      unfinished = "";
      const doing = this.chat(line, cut !== null, sure);
      if (doing === "bye") {
        this.end();
        return this.options.onBye();
      }
      if (doing === "nothing") continue;
      const asked = line;
      const thinking = { level: 0, spoke: false, company: null };
      this.set({ phase: "thinking", heard: asked, ...thinking });
      let came: Came = "kept";
      await this.aloud(async (mouth) => {
        if (doing === "welcome") mouth.say(say("You're welcome."), "warm");
        else if (doing === "ask") this.ask(mouth);
        else if (doing === "press") {
          mouth.say(
            say(
              "Please press the button for that. A word or two are too short for me to know your voice by.",
            ),
          );
        } else {
          mouth.prepare();
          came = await this.act(asked, mouth, over);
        }
      });
      if (over()) return;
      // They went on speaking before PM had begun to answer, so that was one line.
      if (this.cut === "thinking" && (came as Came) === "open") unfinished = asked;
    }
  }

  /** What a few words are for, before they are a line for the assistant. */
  private chat(
    line: string,
    cut: boolean,
    sure: boolean,
  ): "bye" | "nothing" | "welcome" | "ask" | "press" | "line" {
    const root = this.box.root();
    const press = root && pressedBy(root, line);
    if (press) {
      // Nobody says yes to what they haven't heard.
      if (press.how === "yes" && asks(root) !== this.heard) return "ask";
      const does = press.how === "yes" || press.how === "pick";
      return does && !sure ? "press" : "line";
    }
    const what = meant(line);
    switch (what) {
      case "bye":
        return "bye";
      case "stop":
        // Said while PM spoke, it was for that.
        return cut ? "nothing" : "bye";
      case "wait":
        return "nothing";
      case "thanks":
        return "welcome";
      case "yes":
      case "no": {
        // To an answer that asked nothing it is a nod.
        const answer = newest(this.box.answers.now())?.answer ?? "";
        return /[?？]\s*$/.test(answer) ? "line" : "nothing";
      }
      default:
        return "line";
    }
  }

  private listen(): Ear {
    const begins = this.begins;
    this.begins = false;
    if (begins) this.sounded = false;
    const on = (ear: Ear, event: DictationEvent) => {
      if (ear !== this.ear) return;
      if (event.kind === "open" || event.kind === "level") {
        this.set({ hears: true, hearsBy: ear.company });
      }
      if (event.kind === "level") {
        this.set({ level: event.level });
        if (event.level > 0) this.sounded = true;
        if (event.level > 0 && this.silent !== null) {
          if (this.state.trouble === this.silent) this.set({ trouble: null });
          this.silent = null;
        }
      }
      if (this.mouth && !this.cut) {
        // Without words that come meanwhile it goes by the sound.
        if (!(ear.live ? ear.text : ear.hasSpoken)) return;
        // Somebody with headphones speaks while PM thinks or speaks.
        this.cut = this.mouth.began ? "speaking" : "thinking";
        this.quiet();
        this.set({ phase: "listening", company: ear.company, heard: ear.text });
      }
      switch (event.kind) {
        case "open":
          this.set({ phase: "listening", company: ear.company });
          break;
        case "level":
          this.set({ company: ear.company, spoke: ear.hasSpoken });
          // It waited for somebody who was making a noise and no words.
          this.look();
          break;
        case "words":
        case "saying":
          this.set({ heard: ear.text, spoke: ear.hasSpoken });
          break;
        case "another":
          ear.keepOthers(OTHERS_MOST);
          this.set({ others: [...this.state.others, event.text].slice(-OTHERS_MOST) });
          break;
        case "nothing":
          if (this.sounded) break;
          this.silent = say("Nothing comes from your microphone. {hint}", { hint: event.hint });
          this.set({ trouble: this.silent });
          break;
      }
    };
    const ear = new Ear(this.engine, on, begins);
    void ear.over.then(() => {
      if (this.ear === ear || this.ear === null) this.set({ hears: false, level: 0 });
    });
    return ear;
  }

  /** Let `work` say something, and come back when that was heard or cut off. */
  private async aloud(work: (mouth: Mouth) => Promise<void> | void) {
    const mouth = new Mouth(this.engine, (mouth) => {
      if (this.mouth !== mouth || this.state.phase === "speaking") return;
      this.set({ phase: "speaking", company: mouth.company, trouble: null });
    });
    this.mouth = mouth;
    this.cut = null;
    this.unwanted = false;
    this.reading = null;
    if (this.options.headphones && (this.ear === null || this.ear.isOver)) this.ear = this.listen();
    await work(mouth);
    mouth.close();
    const why = await mouth.over;
    if (this.mouth !== mouth) return;
    this.mouth = null;
    // Without a voice it is there to be read.
    if (this.reading !== null && !mouth.wasCut) this.heard = this.reading;
    // Nobody spoke, and that turn is over by now, or was never to be heard.
    if (this.ear?.isOver && !this.ear.text) this.ear = null;
    if (why) this.set({ trouble: why });
  }

  /** Read out what waits for a yes. */
  private ask(mouth: Mouth) {
    const root = this.box.root();
    if (!root) return;
    readOut(root).forEach((sentence) => mouth.say(sentence));
    this.reading = asks(root);
  }

  /** Do what the line says, and say what comes of it. */
  private async act(line: string, mouth: Mouth, over: () => boolean): Promise<Came> {
    const { box } = this;
    const before = box.answers.now();
    const root = box.root();
    if (!root) return "kept";
    const press = pressedBy(root, line);
    const unheard = asks(root) !== null && asks(root) !== this.heard;
    const shown = press ? readOut(root) : [];

    const sentences = new Sentences();
    const said: string[] = [];
    const tell = (each: Spoken[]) =>
      each.forEach(({ text, tone }) => {
        said.push(text);
        mouth.say(writeTimes(text), tone);
      });
    let written = "";
    let tones: ToneAt[] = [];
    const watching = box.answers.subscribe(() => {
      const now = box.answers.now();
      if (now.running === null || !now.words) return;
      ({ words: written, tones } = now);
      tell(sentences.next(written, false, tones));
    });
    // Whoever wants it no more may say so before the assistant has the line.
    const stopping = setInterval(() => {
      if (this.unwanted) this.stopAnswer();
    }, TRY_STOP);
    try {
      if (press) press.button.click();
      else await box.send(line);
      await this.settled(over);
    } finally {
      watching();
      clearInterval(stopping);
    }
    if (over()) return "kept";

    const { exchanges, lookups } = box.answers.now();
    const answer = newest({ exchanges });
    const isNew = answer !== null && answer.id !== newest(before)?.id;
    if (isNew && !answer.web) {
      // PM may have put a name or a line where the model forgot one.
      const all = sentencesOf(answer.answer);
      const left = sentences.next(written, true, tones);
      const more = all.slice(said.length).map((text, i) => ({ text, tone: left[i]?.tone ?? null }));
      tell(said.every((s, i) => s === all[i]) ? more : left);
    }
    const looking = lookups.some((l) => !before.lookups.some((b) => b.id === l.id));
    if (looking) mouth.say(say("I'm looking that up on the web. I'll tell you what I find."));
    const there = box.root();
    if (there) {
      const now = readOut(there);
      this.reading = asks(there);
      // It asks the same as before, so nothing came of the press: once more, with why if it says so.
      const stands = this.reading !== null && shown.every((sentence) => now.includes(sentence));
      const known = new Set(stands || unheard ? [] : shown);
      now.filter((sentence) => !known.has(sentence)).forEach((sentence) => mouth.say(sentence));
    }
    if (press && mouth.given === 0) {
      mouth.say(press.how === "no" ? say("All right.") : say("Done."));
    }
    this.last = line;
    return press || isNew || looking || !there || canUndo(there) ? "kept" : "open";
  }

  /** Until the box shows everything that comes of a line or a press. */
  private async settled(over: () => boolean) {
    for (let calm = 0; calm < 2 && !over();) {
      await rest(40);
      const root = this.box.root();
      if (!root) return;
      calm = isBusy(root) || this.box.answers.now().running !== null ? 0 : calm + 1;
    }
  }

  /** What chats have looked up for the box, and what they couldn't. */
  private lookedUp(): { key: string; question: string; text: string }[] {
    const { exchanges, lookups } = this.box.answers.now();
    return [
      ...exchanges
        .filter((e) => e.web)
        .map((e) => ({ key: `found ${e.id}`, question: e.question, text: e.answer }))
        .reverse(),
      ...lookups.flatMap((l) =>
        l.failed === null ? [] : [{ key: `failed ${l.id}`, question: l.question, text: l.failed }],
      ),
    ];
  }

  private news() {
    return this.lookedUp().filter((one) => !this.known.has(one.key));
  }

  /** Something may have come back from the web. It waits for somebody who is speaking. */
  private look() {
    if (this.mouth || !this.ear || this.ear.isSpeaking || this.news().length === 0) return;
    this.ear.drop();
  }

  private tellNews(mouth: Mouth) {
    for (const { key, question, text } of this.news()) {
      this.known.add(key);
      // They may have talked about something else since.
      if (question !== this.last) mouth.say(say("You asked: {question}", { question }));
      sentencesOf(text).forEach((sentence) => mouth.say(writeTimes(sentence)));
    }
  }
}
