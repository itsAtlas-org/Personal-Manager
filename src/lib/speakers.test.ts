// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";

import de from "../locales/de/system.json";
import hi from "../locales/hi/system.json";
import zh from "../locales/zh-Hans/system.json";
import {
  cleanName,
  guessNames,
  OTHERS_WORDS,
  quoteOf,
  renameSpeakers,
  SPEAKER_WORDS,
  speakersIn,
  turnsOf,
  YOU_WORDS,
} from "./speakers";
import type { Attended } from "./types";

const MEETING = [
  "Recorded on 01-07-2026, 10:02 to 11:04.",
  "",
  "## Summary",
  "",
  "Speaker 1 will water the garden. You help Speaker 10.",
  "",
  "## What was said",
  "",
  "**Speaker 1** (0:03) Good morning. Speaker 2 is late.",
  "",
  "**You** (0:20) Shall we begin?",
  "",
  "**Speaker 10** (1:02:05) **Bold** (0:10) words.",
  "",
].join("\n");

const renaming = (text: string, names: Record<string, string>) =>
  renameSpeakers(text, new Map(Object.entries(names)));
const renamed = (text: string, names: Record<string, string>) => renaming(text, names).text;
/** A meeting of these speakers, with this summary. */
const summed = (summary: string, ...who: string[]) =>
  [
    "",
    "Recorded on 01-07-2026, 10:02 to 11:04. A speech model wrote this down.",
    `## Summary\n\n${summary}`,
    "## What was said",
    ...who.map((name, i) => `**${name}** (0:0${i}) It may rain.`),
  ].join("\n\n");

const person = (name: string, ...more: string[]): Attended => ({
  name,
  called: [name.split(" ")[0], ...more],
  you: false,
});
const [SAM, NOOR, LEE] = [person("Sam Okafor"), person("Noor Haddad"), person("Lee Wong")];
const ME: Attended = { ...person("Robin Ash"), you: true };

/** A talk, a line each: "2 Good morning" is Speaker 2, "you Hello" the user. */
const talk = (...lines: string[]) =>
  turnsOf(
    lines
      .map((line, i) => {
        const [who, ...words] = line.split(" ");
        return `**${who === "you" ? "You" : `Speaker ${who}`}** (0:${10 + i}) ${words.join(" ")}`;
      })
      .join("\n\n"),
  );
const guessed = (turns: ReturnType<typeof talk>, people: Attended[]) =>
  Object.fromEntries([...guessNames(turns, people)].map(([who, g]) => [who, g.name]));

describe("the speakers of a meeting", () => {
  it("are read from its paragraphs, with when they spoke", () => {
    const turns = turnsOf(MEETING);
    expect(turns.map((t) => [t.who, t.at])).toEqual([
      ["Speaker 1", 3],
      ["You", 20],
      ["Speaker 10", 3725],
    ]);
    expect(turns[2].words).toBe("**Bold** (0:10) words.");
    expect(speakersIn([...turns, turns[0]])).toEqual(["Speaker 1", "You", "Speaker 10"]);
    // A meeting where nobody was told apart, and any other document.
    expect(turnsOf("**0:03** Good morning.\n\n**Note** the time")).toEqual([]);
  });

  it("get their names in the paragraphs and the summary, never in what was said", () => {
    const now = renamed(MEETING, { "Speaker 1": "Sam", "Speaker 10": "Noor", You: "Robin" });
    expect(now).toContain("Sam will water the garden. You help Noor.");
    expect(now).toContain("**Sam** (0:03) Good morning. Speaker 2 is late.");
    expect(now).toContain("**Robin** (0:20) Shall");
    expect(now).toContain("**Noor** (1:02:05) **Bold** (0:10) words.");
    // And their right ones when those were wrong.
    const swapped = renamed(now, { Sam: "Noor", Noor: "Sam" });
    expect(swapped).toContain("Noor will water the garden. You help Sam.");
    expect(speakersIn(turnsOf(swapped))).toEqual(["Noor", "Robin", "Sam"]);
  });

  it("may have any name", () => {
    for (const name of ["J_R *the* [boss]", "O'Neil-Smith", "李 小龙", "$& $1", "A\\b"]) {
      const now = renamed(MEETING, { "Speaker 1": name });
      expect(turnsOf(now)[0].who).toBe(name);
      const back = renamed(now, { [name]: "Speaker 1" });
      expect(back).toBe(MEETING);
    }
    expect(renamed(MEETING, { "Speaker 1": "" })).toBe(MEETING);
    expect(cleanName("  Sam \n Okafor ")).toBe("Sam Okafor");
    expect(cleanName("a".repeat(200))).toHaveLength(80);
  });

  it("are found in a summary without spaces, too", () => {
    for (const [was, now] of [
      ["Speaker 1は水をやる。", "Samは水をやる。"],
      ["由Speaker 1负责，Speaker 2和Speaker 1负责。", "由Sam负责，Speaker 2和Sam负责。"],
      ["Speaker 1가 물을 준다. Speaker 10가 온다.", "Sam가 물을 준다. Speaker 10가 온다."],
      ["Speaker 1s Garten. Loudspeaker 1.", "Sams Garten. Loudspeaker 1."],
    ]) {
      const text = summed(was, "Speaker 1", "Speaker 2");
      const done = renamed(text, { "Speaker 1": "Sam" });
      expect(done).toBe(summed(now, "Sam", "Speaker 2"));
      const right = renamed(done, { Sam: "Noor" });
      expect(right.includes("Noor") && !right.includes("Sam负")).toBe(true);
    }
  });

  it("are told from each other and from other words in the summary", () => {
    const two = summed("Sam Lee mends the roof. Sam waters.", "Sam", "Sam Lee");
    expect(renaming(two, { Sam: "Noor", "Sam Lee": "Sam Lee" })).toEqual({
      text: summed("Sam Lee mends the roof. Noor waters.", "Noor", "Sam Lee"),
      left: [],
    });
    const words = "A decision was made. May brings paint in May. Ada waits.";
    const now = renaming(summed(words, "A", "May", "Ada", "kim"), {
      A: "Adam",
      May: "May Hill",
      Ada: "Ada Byron",
      kim: "Kim",
    });
    expect(now).toEqual({
      text: summed(words.replace("Ada", "Ada Byron"), "Adam", "May Hill", "Ada Byron", "Kim"),
      left: ["A", "May"],
    });
    expect(renamed(summed("Others will tell You.", "You", "Others"), { Others: "Noor" })).toBe(
      summed("Noor will tell You.", "You", "Noor"),
    );
  });

  it("are known in every language PM writes the document in", () => {
    const all = [de, hi, zh] as Record<string, string>[];
    expect(YOU_WORDS).toEqual(["You", ...all.map((words) => words.You)]);
    expect(OTHERS_WORDS).toEqual(["Others", ...all.map((words) => words.Others)]);
    expect(SPEAKER_WORDS.map((word) => `${word} {n}`)).toEqual([
      "Speaker {n}",
      ...all.map((words) => words["Speaker {n}"]),
    ]);

    const line =
      "Recorded on {day}, {start} to {end}. A speech model wrote this down, so check names and figures.";
    for (const [i, words] of all.entries()) {
      const [you, who] = [YOU_WORDS[i + 1], `${SPEAKER_WORDS[i + 1]} 1`];
      const first = words[line]
        .replace("{day}", "01-07-2026")
        .replace("{start}", "10:02")
        .replace("{end}", "11:04");
      const text = `${first}\n\n## ${words.Summary}\n\n${who}: ${you}.\n\n**${you}** (0:00) A\n\n**${who}** (0:02) ${who}\n`;
      expect(renamed(text, { [you]: "Mara", [who]: "Sam Lee" })).toBe(
        `${first}\n\n## ${words.Summary}\n\nSam Lee: ${you}.\n\n**Mara** (0:00) A\n\n**Sam Lee** (0:02) ${who}\n`,
      );
      expect(
        guessNames(turnsOf(text), [person("Sam Lee"), { ...person("Mara"), you: true }]),
      ).toEqual(new Map([[who, { name: "Sam Lee", why: { kind: "left" }, known: true }]]));
    }
  });

  it("are shown with something they said", () => {
    const turns = talk("1 Hi.", "1 Shall we talk about the roof of the shed today?", "2 Yes.");
    expect(quoteOf(turns, "Speaker 1")).toBe("Shall we talk about the roof of the shed today?");
    expect(quoteOf(turns, "Speaker 1", 20)).toBe("Shall we talk about…");
    expect(quoteOf(turns, "Speaker 2")).toBe("Yes.");
  });
});

describe("a name is guessed", () => {
  it("when somebody says who they are", () => {
    const turns = talk(
      "1 Hello, I’m Sam and I grow beans.",
      "2 Hi! Noor here.",
      "3 Mein Name ist Lee.",
    );
    expect(guessed(turns, [LEE, NOOR, SAM])).toEqual({
      "Speaker 1": "Sam Okafor",
      "Speaker 2": "Noor Haddad",
      "Speaker 3": "Lee Wong",
    });
    expect(guessNames(turns, [SAM]).get("Speaker 1")).toMatchObject({
      known: true,
      why: { kind: "said", at: 10 },
    });
    expect(guessed(talk("1 I'm Sam's neighbour.", "2 I see."), [SAM, NOOR])).toEqual({});
  });

  it("when others call them by it", () => {
    const turns = talk(
      "you Sam, how is the garden?",
      "2 Dry. We need rain.",
      "you Thanks, Sam. And the shed?",
      "1 It leaks.",
      "2 Ask Noor.",
    );
    expect(guessed(turns, [ME, NOOR, SAM])).toEqual({
      "Speaker 2": "Sam Okafor",
      "Speaker 1": "Noor Haddad",
    });
    expect(guessNames(turns, [ME, NOOR, SAM]).get("Speaker 1")?.why).toEqual({ kind: "left" });
  });

  it("when they are called in the middle of a sentence, but not in a list", () => {
    const people = [SAM, NOOR, LEE];
    const asked = talk("1 What do you think, Noor, is green all right?", "2 It is.", "3 Good.");
    expect(guessed(asked, people)).toEqual({ "Speaker 2": "Noor Haddad" });
    for (const list of [
      "We ask Lee, Noor, and Sam.",
      "I saw Lee, Sam, Noor and a dog there.",
      "I talked to Sam.",
    ]) {
      expect(guessed(talk(`1 ${list}`, "2 It is.", "3 Good."), people)).toEqual({});
    }
  });

  it("when their own hello was heard wrong", () => {
    const people = [SAM, NOOR, LEE];
    const turns = talk("1 Hello, on Sam. The ground is dry.", "2 Thank you, Sam.");
    expect(guessed(turns, people)).toEqual({ "Speaker 1": "Sam Okafor" });
  });

  it("by a nickname, with or without its accents", () => {
    const jose = person("José Marín", "Pepe");
    expect(guessed(talk("1 I'm Jose.", "2 Hi."), [jose, SAM, NOOR])).toEqual({
      "Speaker 1": "José Marín",
    });
    expect(guessed(talk("2 What do you think, Pepe?", "1 Good.", "3 Yes."), [jose, SAM])).toEqual({
      "Speaker 1": "José Marín",
    });
  });

  it("when they are the only one left", () => {
    const one = talk("you Good morning.", "1 Hello.");
    expect(guessed(one, [ME, SAM])).toEqual({ "Speaker 1": "Sam Okafor" });
    expect(guessed(one, [ME, SAM, NOOR])).toEqual({});
    const others = turnsOf("**You** (0:01) Hello.\n\n**Others** (0:03) Hi.");
    expect(guessed(others, [ME, SAM])).toEqual({ Others: "Sam Okafor" });
    // In one room the user is one of the voices.
    expect(guessed(talk("1 Good morning.", "2 Hello, Robin."), [ME, SAM])).toEqual({});
    expect(guessed(talk("1 I'm Robin.", "2 Hello."), [ME, SAM])).toEqual({
      "Speaker 1": "Robin Ash",
      "Speaker 2": "Sam Okafor",
    });
  });

  it("only for those without one, and for nobody who has theirs", () => {
    const named = "**Sam** (0:01) Hello.\n\n**Speaker 2** (0:03) Hi, I'm Sam.";
    const call = turnsOf(`${named}\n\n**You** (0:09) Good.`);
    expect(guessed(call, [SAM, NOOR])).toEqual({ "Speaker 2": "Noor Haddad" });
    // Around one microphone it may be the user, whose name PM doesn't know.
    expect(guessed(turnsOf(named), [SAM, NOOR])).toEqual({});
  });

  it("not when it might as well be somebody else", () => {
    const kims = [person("Kim Berg"), person("Kim Lund")];
    expect(guessed(talk("1 I'm Kim.", "2 Hello."), kims)).toEqual({});
    const both = talk("1 I'm Sam.", "2 I'm Sam.", "3 Hi.");
    expect(guessed(both, [SAM, NOOR])).toEqual({});
  });

  it("in German, Hindi and Chinese", () => {
    const [li, zhang] = [person("李娜", "小娜"), person("张和平", "和平")];
    const [asha, ravi] = [person("आशा वर्मा"), person("रवि जोशी")];
    const lines: [string[], Attended[], string][] = [
      [["1 Hier spricht Sam.", "2 Gut.", "3 Ja."], [SAM, NOOR, LEE], "Sam Okafor"],
      [["2 Was meinst du Sam?", "1 Ja.", "3 Gut."], [SAM, NOOR, LEE], "Sam Okafor"],
      [["1 大家好，我是李娜。", "2 好。", "3 嗯。"], [li, zhang, SAM], "李娜"],
      [["1 我叫小娜，来自北京。", "2 好。", "3 嗯。"], [li, zhang, SAM], "李娜"],
      [["1 数字在表里。", "2 谢谢李娜。", "3 嗯。"], [li, zhang, SAM], "李娜"],
      [["2 小娜你觉得呢？", "1 可以。", "3 嗯。"], [li, zhang, SAM], "李娜"],
      [["2 这个怎么办，李娜？", "1 可以。", "3 嗯。"], [li, zhang, SAM], "李娜"],
      [["1 नमस्ते, मैं आशा बोल रही हूं।", "2 जी।", "3 हां।"], [asha, ravi, SAM], "आशा वर्मा"],
      [["1 काम हो गया।", "2 धन्यवाद आशा।", "3 हां।"], [asha, ravi, SAM], "आशा वर्मा"],
      [["2 ठीक है, आशा जी, आप बताइए।", "1 जी।", "3 हां।"], [asha, ravi, SAM], "आशा वर्मा"],
    ];
    for (const [said, people, name] of lines) {
      expect(guessed(talk(...said), people), said.join(" ")).toEqual({ "Speaker 1": name });
    }
  });

  it("not from a name that says something else", () => {
    const [li, zhang] = [person("李娜"), person("张和平")];
    for (const said of [
      "我是李娜的同事。",
      "这是李娜，她不在。",
      "谢谢李娜的帮助。",
      "李娜，张和平，还有我。",
    ]) {
      expect(guessed(talk(`1 ${said}`, "2 好。", "3 嗯。"), [li, zhang, SAM]), said).toEqual({});
    }
    // A vowel is a mark in Hindi, and makes another name.
    const [ram, rama] = [person("राम"), person("रमा")];
    expect(guessed(talk("1 मैं रमा हूं।", "2 जी।", "3 हां।"), [ram, rama, SAM])).toEqual({
      "Speaker 1": "रमा",
    });
  });

  it("without the calendar, in the other languages of PM", () => {
    const of = (words: string) => guessNames(talk(`1 ${words}`), []).get("Speaker 1")?.name;
    expect(of("Hallo, ich heiße Ada Byron.")).toBe("Ada Byron");
    expect(of("नमस्ते, मेरा नाम आशा वर्मा है।")).toBe("आशा वर्मा");
    expect(of("大家好，我叫张和平，来自北京。")).toBe("张和平");
    expect(of("Ich bin Entwickler.")).toBeUndefined();
    expect(of("我叫外卖。")).toBeUndefined();
    expect(of("大家好，我是主持人。")).toBeUndefined();
  });

  it("without the calendar only as a word that may be a name", () => {
    const turns = talk("1 I'm sorry I'm late.", "2 Hello, I'm Ada Byron.", "3 I am German.");
    const guesses = guessNames(turns, []);
    expect(guesses.get("Speaker 2")).toEqual({
      name: "Ada Byron",
      why: { kind: "said", at: 11 },
      known: false,
    });
    expect(guesses.has("Speaker 1")).toBe(false);
  });
});
