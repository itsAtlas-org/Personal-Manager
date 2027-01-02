// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A talk from both ends: what the person says and hears, against a made-up microphone, voice and Focus box.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TalkState } from "../focusTalk";
import type { DictationEvent, FocusExchange, SpeakingEvent, Tone } from "../types";
import { Talk } from "./controller";
import type { Engine } from "./engine";

const go = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** One that listens or speaks, as Rust has it. */
interface Open<E> {
  on: (event: E) => void;
  over: boolean;
}

/** The microphone and the loudspeaker. */
class Room implements Engine {
  ears: Open<DictationEvent>[] = [];
  mouths: (Open<SpeakingEvent> & { said: string[]; tones: (Tone | null)[]; ended: boolean })[] = [];
  /** Why the microphone or the voice can't be had. */
  deaf: string | null = null;
  dumb: string | null = null;

  /** Words come while somebody speaks. */
  live = true;
  /** Only the person's own voice is among the words. */
  checked = false;
  /** For each turn whether it was the first of a talk. */
  begun: boolean[] = [];
  done = vi.fn(async () => {});

  listen = async (on: (event: DictationEvent) => void, begins: boolean) => {
    if (this.deaf) throw this.deaf;
    this.begun.push(begins);
    this.ears.push({ on, over: false });
    return { id: this.ears.length - 1, company: null, live: this.live, checked: this.checked };
  };
  drop = async (id: number) => {
    this.ears[id].over = true;
  };
  voice = async (on: (event: SpeakingEvent) => void) => {
    if (this.dumb) throw this.dumb;
    this.mouths.push({ on, over: false, said: [], tones: [], ended: false });
    return { id: this.mouths.length - 1, company: "ElevenLabs" };
  };
  speak = async (id: number, sentence: string, tone: Tone | null) => {
    this.mouths[id].said.push(sentence);
    this.mouths[id].tones.push(tone);
  };
  endSpeaking = async (id: number) => {
    this.mouths[id].ended = true;
  };
  hush = async (id: number) => {
    this.mouths[id].over = true;
  };

  get ear() {
    return this.ears[this.ears.length - 1];
  }
  get mouth() {
    return this.mouths[this.mouths.length - 1];
  }
  isListening = () => this.ears.some((ear) => !ear.over);

  /** The person says it, and is done. */
  async say(text: string) {
    await this.begin(text);
    this.ear.over = true;
    this.ear.on({ kind: "words", done: [text], text: "" });
    this.ear.on({ kind: "over", why: null, again: null });
    await go(200);
  }
  /** They begin to. */
  async begin(text: string) {
    this.ear.on({ kind: "open" });
    this.ear.on({ kind: "words", done: [], text });
    await go();
  }
  /** So loud for so many tenths of a second. */
  async sound(level: number, times = 1) {
    for (let n = 0; n < times; n += 1) {
      this.ear.on({ kind: "level", level });
      await go(100);
    }
  }
  /** Everything PM has said is heard, and returned. */
  async hear() {
    const { mouth } = this;
    mouth.on({ kind: "saying", n: 0 });
    await go();
    expect(mouth.ended).toBe(true);
    mouth.over = true;
    mouth.on({ kind: "over", why: null });
    await go();
    return mouth.said;
  }
}

let room: Room;
let page: HTMLElement;
let talk: TalkState;
const readers = new Set<() => void>();
const now = (next: Partial<TalkState>) => {
  talk = { ...talk, ...next };
  readers.forEach((r) => r());
};
const send = vi.fn<(line: string) => Promise<void>>();
const stop = vi.fn(async () => {});
const onBye = vi.fn();

const exchange = (id: number, question: string, answer: string, web = false) =>
  ({ id, question, answer, web: web ? {} : null }) as unknown as FocusExchange;

const begin = (headphones = false) => {
  const it = new Talk(
    room,
    {
      root: () => page,
      send,
      stop,
      answers: {
        now: () => talk,
        subscribe: (r) => {
          readers.add(r);
          return () => void readers.delete(r);
        },
      },
    },
    { headphones, onBye },
  );
  it.start();
  return it;
};

/** The assistant writes `words`, piece by piece, and the answer is kept. */
const answers = (id: number, words: string[], kept = words.join("")) =>
  send.mockImplementationOnce(async (line) => {
    now({ running: line, words: "" });
    for (const word of words) {
      await new Promise((r) => setTimeout(r, 10));
      now({ words: talk.words + word });
    }
    now({ running: null, words: "", exchanges: [exchange(id, line, kept), ...talk.exchanges] });
  });

beforeEach(() => {
  vi.useFakeTimers();
  room = new Room();
  page = document.createElement("div");
  talk = { exchanges: [], running: null, lookups: [], words: "", tones: [] } as TalkState;
  send.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  readers.clear();
  vi.useRealTimers();
});

describe("a talk", () => {
  it("goes in turns, and PM never hears itself", async () => {
    const it = begin();
    await go();
    expect(it.now().phase).toBe("opening");
    answers(1, ["You have ", "two things today. ", "The bank [T1]. And", " the dentist."]);
    await room.begin("what is on");
    expect(it.now()).toMatchObject({ phase: "listening", heard: "what is on" });
    await room.say("What is on today?");
    expect(send).toHaveBeenCalledWith("What is on today?");
    expect(it.now()).toMatchObject({ phase: "thinking", heard: "What is on today?" });
    expect(room.isListening()).toBe(false);
    const heard = room.hear();
    await go();
    expect(await heard).toEqual(["You have two things today.", "The bank.", "And the dentist."]);
    expect(room.isListening()).toBe(true);
    await room.begin("");
    expect(it.now()).toMatchObject({ phase: "listening", heard: "" });
  });

  it("begins to speak while the answer is still being written", async () => {
    const it = begin();
    await go();
    let end = () => {};
    send.mockImplementationOnce(async (line) => {
      now({ running: line, words: "First one. And" });
      await new Promise<void>((r) => (end = r));
      now({ running: null, words: "", exchanges: [exchange(1, line, "First one. And second.")] });
    });
    await room.say("Tell me");
    expect(room.mouth.said).toEqual(["First one."]);
    room.mouth.on({ kind: "saying", n: 0 });
    expect(it.now()).toMatchObject({ phase: "speaking", company: "ElevenLabs" });
    end();
    await go(200);
    expect(room.mouth.said).toEqual(["First one.", "And second."]);
  });

  it("says each sentence in the tone the assistant gave it, and the last one too", async () => {
    begin();
    await go();
    send.mockImplementationOnce(async (line) => {
      now({ running: line, words: "", tones: [{ at: 0, tone: "cheerful" }] });
      const words = "You're free. The bank is late [T1]. ";
      now({ words });
      now({ tones: [...talk.tones, { at: words.length, tone: "gentle" }] });
      now({ words: `${words}Rest a bit` });
      const kept = `You're free. The bank is late [Bank](#pm-open/task/1). Rest a bit`;
      now({ running: null, words: "", tones: [], exchanges: [exchange(1, line, kept)] });
    });
    await room.say("Tell me");
    expect(room.mouth.said).toEqual(["You're free.", "The bank is late.", "Rest a bit"]);
    expect(room.mouth.tones).toEqual(["cheerful", null, "gentle"]);
  });

  it("gets the voice ready while the assistant thinks, and lets it go when it has nothing to say", async () => {
    begin();
    await go();
    let end = () => {};
    send.mockImplementationOnce(() => new Promise<void>((r) => (end = r)));
    await room.say("Hide the quotes");
    expect(room.mouths).toHaveLength(1);
    expect(room.mouth).toMatchObject({ said: [], over: false });
    end();
    await go(200);
    expect(room.mouth).toMatchObject({ said: [], over: true });
    expect(room.isListening()).toBe(true);
  });

  it("says what PM put into an answer that the model forgot, and no link", async () => {
    begin();
    await go();
    answers(1, ["Two things."], "Two things.\n- The bank [Bank](#pm-open/task/1)\n- The dentist");
    await room.say("And tomorrow?");
    expect(room.mouth.said).toEqual(["Two things.", "The bank", "The dentist"]);
  });

  it("reads what the box asks, and a yes presses its button", async () => {
    begin();
    await go();
    const press = vi.fn(() => {
      page.innerHTML = `<ul data-aloud><li>Added the task Call the bank<ul><li>Do on: 05-01</li></ul></li></ul>
        <button data-say="undo">Undo</button>`;
    });
    send.mockImplementationOnce(async () => {
      page.innerHTML = `<ul data-aloud><li>Add the task Call the bank<ul><li>Do on: 05-01</li></ul></li></ul>
        <button data-say="yes" data-ask="Shall I do that?">Yes</button><button data-say="no">No</button>`;
      page.querySelector("button")?.addEventListener("click", press);
    });
    await room.say("Add a task to call the bank on Tuesday");
    expect(await room.hear()).toEqual([
      "Add the task Call the bank",
      "Do on: 05-01",
      "Shall I do that?",
    ]);
    await room.say("Yes, please.");
    expect(press).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    // Only what is new.
    expect(await room.hear()).toEqual(["Added the task Call the bank"]);
  });

  it("names the things to pick from, and takes the one that is meant", async () => {
    begin();
    await go();
    page.innerHTML = `<p data-aloud>Which one do you mean?</p>
      <button data-say="pick">Bank, 05-01</button><button data-say="pick">Dentist</button>
      <button data-say="no">None of these</button>`;
    const second = vi.fn(() => (page.innerHTML = ""));
    page.querySelectorAll("button")[1].addEventListener("click", second);
    await room.say("Move it to Friday");
    expect(await room.hear()).toEqual([
      "Which one do you mean?",
      "Number 1: Bank, 05-01.",
      "Number 2: Dentist.",
    ]);
    await room.say("The second one");
    expect(second).toHaveBeenCalledOnce();
    expect(await room.hear()).toEqual(["Done."]);
  });

  it("lets a yes count only for what was read out to its end", async () => {
    begin();
    await go();
    // Typed before the talk.
    page.innerHTML = `<p data-aloud>Delete the task Bank</p>
      <button data-say="yes" data-ask="Shall I do that?">Yes</button>`;
    const press = vi.fn(() => (page.innerHTML = ""));
    page.querySelector("button")!.addEventListener("click", press);
    await room.say("Yes.");
    expect(room.mouth.said).toEqual(["Delete the task Bank", "Shall I do that?"]);
    // They cut it off: once more.
    room.mouth.on({ kind: "saying", n: 0 });
    now({});
    const cut = room.mouths.length;
    room.mouth.over = true;
    room.mouth.on({ kind: "over", why: null });
    await go();
    await room.say("Thanks");
    expect(await room.hear()).toEqual(["You're welcome."]);
    expect([press.mock.calls.length, cut]).toEqual([0, 1]);
    await room.say("Yes.");
    expect(press).toHaveBeenCalledOnce();
  });

  it("asks again when the question was cut off", async () => {
    const it = begin();
    await go();
    page.innerHTML = `<p data-aloud>Delete the task Bank</p>
      <button data-say="yes" data-ask="Shall I do that?">Yes</button>`;
    const press = vi.fn();
    page.querySelector("button")!.addEventListener("click", press);
    await room.say("Yes.");
    room.mouth.on({ kind: "saying", n: 0 });
    it.quiet();
    await go();
    await room.say("Yes.");
    expect(press).not.toHaveBeenCalled();
    expect(await room.hear()).toEqual(["Delete the task Bank", "Shall I do that?"]);
  });

  it("says why when nothing came of a yes, and never that it is done", async () => {
    begin();
    await go();
    const strip = `<p data-aloud>Add the task Bank</p>
      <button data-say="yes" data-ask="Shall I do that?">Yes</button>`;
    const note = `<p data-aloud>PM couldn't save it.</p>`;
    send.mockImplementationOnce(async () => {
      page.innerHTML = strip;
      page.querySelector("button")!.addEventListener("click", () => {
        page.insertAdjacentHTML("afterbegin", note);
      });
    });
    await room.say("Add the task Bank");
    await room.hear();
    await room.say("Yes.");
    expect(await room.hear()).toEqual([
      "PM couldn't save it.",
      "Add the task Bank",
      "Shall I do that?",
    ]);
  });

  it("takes anything else for a new line", async () => {
    begin();
    await go();
    page.innerHTML = `<button data-say="yes">Yes</button>`;
    await room.say("Yes, and what is on tomorrow?");
    expect(send).toHaveBeenCalledWith("Yes, and what is on tomorrow?");
  });

  it("knows a nod, a thank you and a goodbye", async () => {
    begin();
    await go();
    await room.say("Okay.");
    await room.say("Hold on");
    expect([send.mock.calls.length, room.mouths.length]).toEqual([0, 0]);
    await room.say("Thank you!");
    expect(await room.hear()).toEqual(["You're welcome."]);
    await room.say("Goodbye.");
    expect(onBye).toHaveBeenCalledOnce();
    expect(room.isListening()).toBe(false);
  });

  it("goes on when only the voice fails", async () => {
    room.dumb = "PM has no voice here.";
    const it = begin();
    await go();
    answers(1, ["Two things."]);
    await room.say("What is on?");
    await go();
    expect(it.now().trouble).toBe("PM has no voice here.");
    expect(room.isListening()).toBe(true);
  });

  it("pauses when the microphone fails, and goes on when it is told to", async () => {
    room.deaf = "No microphone.";
    const it = begin();
    await go();
    expect(it.now()).toMatchObject({ phase: "paused", why: "No microphone." });
    room.deaf = null;
    it.goOn();
    await go();
    await room.begin("hello");
    expect(it.now()).toMatchObject({ phase: "listening", heard: "hello", why: null });
    it.pause();
    expect(room.isListening()).toBe(false);
    expect(it.now()).toMatchObject({ phase: "paused", why: null, heard: "" });
  });

  it("drops what it heard when somebody else took the microphone", async () => {
    const it = begin();
    await go();
    await room.begin("Write to Sam that");
    room.ear.over = true;
    room.ear.on({ kind: "over", why: "PM is listening somewhere else now.", again: null });
    await go(200);
    expect(it.now()).toMatchObject({
      phase: "paused",
      why: "PM is listening somewhere else now.",
      heard: "",
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("says which turn begins a talk", async () => {
    const it = begin();
    await go();
    answers(1, ["One."]);
    await room.say("Tell me");
    await room.hear();
    it.pause();
    it.goOn();
    await go();
    expect(room.begun).toEqual([true, false, true]);
  });

  it("ends a turn when they say that they are done", async () => {
    const it = begin();
    await go();
    expect(it.now()).toMatchObject({ hears: false, spoke: false });
    await room.begin("");
    await room.sound(0.1);
    expect(it.now()).toMatchObject({ hears: true, spoke: false });
    await room.sound(0.6, 3);
    expect(it.now().spoke).toBe(true);
    it.done();
    expect(room.done).toHaveBeenCalledWith(0);
    expect(it.now().phase).toBe("listening");
  });

  it("gives up after some turns without a word", async () => {
    const it = begin();
    await go();
    for (let n = 0; n < 3; n += 1) {
      room.ear.over = true;
      room.ear.on({ kind: "over", why: null, again: null });
      await go();
    }
    expect(it.now().phase).toBe("paused");
    expect(room.isListening()).toBe(false);
  });

  it("is quiet when it is told to, and listens", async () => {
    const it = begin();
    await go();
    answers(1, ["One. ", "Two. "]);
    await room.say("Tell me");
    room.mouth.on({ kind: "saying", n: 0 });
    it.quiet();
    await go();
    expect(room.mouth.over).toBe(true);
    expect(room.isListening()).toBe(true);
  });

  it("remembers a stop that comes before the assistant has the line", async () => {
    const it = begin();
    await go();
    let end = () => {};
    send.mockImplementationOnce(async (line) => {
      await new Promise((r) => setTimeout(r, 300));
      now({ running: line, words: "" });
      await new Promise<void>((r) => (end = r));
      now({ running: null });
    });
    stop.mockClear().mockImplementationOnce(async () => end());
    await room.say("Tell me");
    it.quiet();
    expect(stop).not.toHaveBeenCalled();
    await go(500);
    expect(stop).toHaveBeenCalledOnce();
    expect(room.isListening()).toBe(true);
  });

  it("says that nothing comes from the microphone, until something does", async () => {
    const it = begin();
    await go();
    room.ear.on({ kind: "open" });
    room.ear.on({ kind: "level", level: 0 });
    room.ear.on({ kind: "nothing", hint: "See that it is on." });
    expect(it.now().trouble).toBe("Nothing comes from your microphone. See that it is on.");
    room.ear.on({ kind: "level", level: 0 });
    expect(it.now().trouble).not.toBeNull();
    room.ear.on({ kind: "level", level: 0.2 });
    expect(it.now().trouble).toBeNull();
    // It works, so a silence between the words is no fault of it.
    room.ear.on({ kind: "level", level: 0 });
    room.ear.on({ kind: "nothing", hint: "See that it is on." });
    expect(it.now().trouble).toBeNull();
    // Another one may be there when the talk goes on.
    it.pause();
    it.goOn();
    await go();
    room.ear.on({ kind: "open" });
    room.ear.on({ kind: "nothing", hint: "See that it is on." });
    expect(it.now().trouble).not.toBeNull();
  });

  it("says nothing more once it has ended", async () => {
    const it = begin();
    await go();
    answers(1, ["One. ", "Two. "]);
    void room.say("Tell me");
    await go(12);
    it.end();
    await go(500);
    expect(room.mouths.every((mouth) => mouth.over)).toBe(true);
    expect(room.isListening()).toBe(false);
    expect(readers.size).toBe(0);
  });

  it("answers a typed line aloud", async () => {
    const it = begin();
    await go();
    answers(1, ["One."]);
    expect(it.take("Typed")).toBe(true);
    await go(200);
    expect(send).toHaveBeenCalledWith("Typed");
    expect(room.isListening()).toBe(false);
    expect(await room.hear()).toEqual(["One."]);
    it.pause();
    expect(it.take("Typed")).toBe(false);
  });
});

describe("what a chat looks up on the web", () => {
  it("is read once it is there, and nobody speaks", async () => {
    begin();
    await go();
    send.mockImplementationOnce(async (question) =>
      now({ lookups: [{ id: 1, question, chat: 1, words: null, failed: null }] }),
    );
    await room.say("When does the museum open?");
    expect(await room.hear()).toEqual([
      "I'm looking that up on the web. I'll tell you what I find.",
    ]);
    const found = exchange(1, "When does the museum open?", "At ten [1].", true);
    await room.begin("and");
    now({ lookups: [], exchanges: [found] });
    await go();
    expect(room.mouths).toHaveLength(1);
    answers(2, ["Nothing."]);
    await room.say("and what is on today?");
    expect(await room.hear()).toEqual(["Nothing."]);
    await go();
    expect(await room.hear()).toEqual(["You asked: When does the museum open?", "At ten."]);
    expect(room.isListening()).toBe(true);
  });
});

it("waits with it for somebody who speaks where words come only at the end", async () => {
  room.live = false;
  begin();
  await go();
  const found = exchange(1, "When does the museum open?", "At ten.", true);
  await room.begin("");
  await room.sound(0.1);
  await room.sound(0.6, 4);
  now({ exchanges: [found] });
  await room.sound(0.1, 20);
  expect([room.isListening(), room.mouths.length]).toEqual([true, 0]);
  answers(2, ["Nothing."]);
  await room.say("And what is on today?");
  expect(await room.hear()).toEqual(["Nothing."]);
});

it("doesn't wait with it for a door that was shut", async () => {
  begin();
  await go();
  await room.begin("");
  await room.sound(0.1);
  await room.sound(0.6);
  now({ exchanges: [exchange(1, "When does the museum open?", "At ten.", true)] });
  expect(room.isListening()).toBe(true);
  await room.sound(0.1, 20);
  await go();
  expect(room.mouth.said).toEqual(["You asked: When does the museum open?", "At ten."]);
});

describe("with only their voice", () => {
  const ask = () => {
    page.innerHTML = `<p data-aloud>Delete the task Bank</p>
      <button data-say="yes" data-ask="Shall I do that?">Yes</button><button data-say="no">No</button>`;
    const pressed = vi.fn(() => (page.innerHTML = ""));
    page.querySelectorAll("button").forEach((b) => b.addEventListener("click", pressed));
    return pressed;
  };

  beforeEach(() => void (room.checked = true));

  it("has a hand press yes, and takes a no", async () => {
    const it = begin();
    await go();
    const pressed = ask();
    await room.say("Yes.");
    expect(await room.hear()).toEqual(["Delete the task Bank", "Shall I do that?"]);
    await room.say("Yes.");
    expect(await room.hear()).toEqual([expect.stringMatching(/^Please press the button/)]);
    await room.say("Yes, go ahead.");
    expect(await room.hear()).toEqual([expect.stringMatching(/^Please press the button/)]);
    expect(pressed).not.toHaveBeenCalled();
    // Typed, it is a hand.
    expect(it.take("Yes")).toBe(true);
    await go(200);
    expect(pressed).toHaveBeenCalledOnce();
    await room.hear();
    const refused = ask();
    await room.say("No.");
    expect(refused).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });

  /** What PM hears of a voice, which isn't told apart before it is over. */
  const hears = async (...events: ({ others: string } | { mine: string } | { now: string })[]) => {
    room.ear.on({ kind: "open" });
    for (const event of events) {
      if ("others" in event) room.ear.on({ kind: "another", text: event.others });
      else if ("mine" in event) room.ear.on({ kind: "words", done: [event.mine], text: "" });
      room.ear.on({ kind: "saying", text: "now" in event ? event.now : "" });
    }
    await go();
  };
  const ends = async (why: string | null = null) => {
    room.ear.over = true;
    room.ear.on({ kind: "over", why, again: null });
    await go(200);
  };

  it("shows what somebody else said, and sends it only when it was them", async () => {
    const it = begin();
    await go();
    await hears({ now: "turn the radio" });
    expect(it.now()).toMatchObject({ heard: "turn the radio", others: [] });
    await hears({ others: "Turn the radio up." }, { others: "It is my song." });
    const others = ["Turn the radio up.", "It is my song."];
    expect(it.now()).toMatchObject({ phase: "listening", heard: "", others });
    it.leaveOut();
    expect(it.now().others).toEqual([]);
    // In the order it was said, with the rest of that turn.
    await hears({ mine: "Remind me" }, { others: "to call the bank" }, { now: "tomorrow" });
    it.thatWasMe();
    expect(room.done).toHaveBeenCalledWith(0);
    expect(it.now()).toMatchObject({ heard: "Remind me to call the bank tomorrow", others: [] });
    expect(send).not.toHaveBeenCalled();
    await hears({ mine: "tomorrow." });
    await ends();
    expect(send.mock.calls).toEqual([["Remind me to call the bank tomorrow."]]);
  });

  it("keeps it on the screen over the next turns and a pause", async () => {
    const it = begin();
    await go();
    await hears({ others: "Call the bank." });
    await ends();
    expect(it.now()).toMatchObject({ phase: "listening", others: ["Call the bank."] });
    answers(1, ["Nothing."]);
    await hears({ mine: "What is on today?" });
    await ends();
    expect(await room.hear()).toEqual(["Nothing."]);
    it.pause();
    expect(it.now()).toMatchObject({ phase: "paused", others: ["Call the bank."] });
    it.goOn();
    await go();
    await hears({ others: "And the baker." });
    it.pause();
    it.thatWasMe();
    await go(200);
    expect(send.mock.calls[1]).toEqual(["Call the bank. And the baker."]);
    expect(it.now().others).toEqual([]);
  });

  it("sends nothing that can't be seen any more", async () => {
    const it = begin();
    await go();
    await hears(...Array.from({ length: 10 }, (_, n) => ({ others: `Song ${n}.` })));
    it.thatWasMe();
    await ends();
    const [[line]] = send.mock.calls;
    expect(line.startsWith("Song 2.") && line.endsWith("Song 9.")).toBe(true);
  });

  it("presses yes when they say by hand that it was them", async () => {
    const it = begin();
    await go();
    const pressed = ask();
    await room.say("Yes.");
    await room.hear();
    await hears({ others: "Yes." });
    it.thatWasMe();
    await ends();
    expect(pressed).toHaveBeenCalledOnce();
  });

  it("pauses after a minute of somebody else, and says so", async () => {
    const it = begin();
    await go();
    for (let n = 0; n < 5; n += 1) {
      await hears({ others: "The news." });
      await ends();
      expect(it.now().phase).toBe("listening");
      await go(10_000);
    }
    await go(10_000);
    await hears({ others: "The weather." });
    await ends();
    expect(it.now()).toMatchObject({
      phase: "paused",
      why: expect.stringMatching(/somebody else/),
    });
  });
});

describe("with headphones", () => {
  it("shows that the microphone is open while PM thinks and speaks", async () => {
    const it = begin(true);
    await go();
    answers(1, ["One. ", "Two. "]);
    await room.say("Tell me");
    room.mouth.on({ kind: "saying", n: 0 });
    room.ear.on({ kind: "open" });
    await room.sound(0.2);
    expect(it.now()).toMatchObject({ phase: "speaking", hears: true, level: 0.2 });
  });

  it("PM stops at their voice where words come only at the end", async () => {
    room.live = false;
    const it = begin(true);
    await go();
    answers(1, ["One. ", "Two. "]);
    await room.say("Tell me");
    room.mouth.on({ kind: "saying", n: 0 });
    await room.sound(0.1);
    await room.sound(0.6, 2);
    expect(it.now().phase).toBe("speaking");
    await room.sound(0.6);
    expect(room.mouth.over).toBe(true);
    expect(it.now().phase).toBe("listening");
  });

  it("PM stops at the person's first word", async () => {
    const it = begin(true);
    await go();
    answers(1, ["One. ", "Two. "]);
    await room.say("Tell me");
    room.mouth.on({ kind: "saying", n: 0 });
    await go();
    expect(room.isListening()).toBe(true);
    expect(it.now().phase).toBe("speaking");
    await room.begin("no");
    expect(room.mouth.over).toBe(true);
    expect(it.now()).toMatchObject({ phase: "listening", heard: "no" });
    answers(2, ["Three."]);
    await room.say("No, the other one");
    expect(send).toHaveBeenLastCalledWith("No, the other one");
  });

  it("a stop is for what PM was saying", async () => {
    begin(true);
    await go();
    answers(1, ["One. ", "Two. "]);
    await room.say("Tell me");
    room.mouth.on({ kind: "saying", n: 0 });
    await room.say("Stop.");
    expect(onBye).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    expect(room.isListening()).toBe(true);
  });

  it("who goes on speaking before PM has answered has said one line", async () => {
    begin(true);
    await go();
    let end = () => {};
    send.mockImplementationOnce(async (line) => {
      now({ running: line, words: "" });
      await new Promise<void>((r) => (end = r));
      now({ running: null });
    });
    stop.mockImplementationOnce(async () => end());
    await room.say("What is on");
    await room.begin("on");
    expect(stop).toHaveBeenCalledOnce();
    await go(200);
    await room.say("on Friday?");
    expect(send).toHaveBeenLastCalledWith("What is on on Friday?");
  });
});
