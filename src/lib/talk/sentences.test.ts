// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";

import { plain, Sentences, sentencesOf } from "./sentences";

describe("an answer as it is said", () => {
  it.each([
    ["**Two** things are *due* today, `a` and _b_.", "Two things are due today, a and b."],
    ["## Today", "Today"],
    ["- [ ] Call the bank", "Call the bank"],
    ["3. Call the bank", "Call the bank"],
    ["> Quoted", "Quoted"],
    ["| Task | Due |", "Task, Due"],
    ["|---|:-:|", ""],
    ["---", ""],
    ["Open Settings → Voice.", "Open Settings, Voice."],
    ["The dentist [E1] and [T2, T3].", "The dentist and."],
    ['The dentist [Dentist](#pm-open/event/e1 "Open Dentist").', "The dentist."],
    ["See [the page](https://example.com/a) [2].", "See the page."],
    ["It is on https://www.example.com/a/b?c=1 now.", "It is on example.com now."],
    ["Done 🎉 !", "Done!"],
    ["5 * 3 and snake_case_word", "5 * 3 and snake_case_word"],
  ])("%s", (markdown, said) => expect(plain(markdown)).toBe(said));
});

describe("sentences", () => {
  it.each([
    ["One. Two! Three? Four", ["One.", "Two!", "Three?", "Four"]],
    ['He said "no." Then he left.', ['He said "no."', "Then he left."]],
    ["Dr. Ruiz and J. Smith come at 3.30. Good.", ["Dr. Ruiz and J. Smith come at 3.30.", "Good."]],
    ["Am 14. Oktober, z. B. um 15 Uhr. Gut.", ["Am 14. Oktober, z. B. um 15 Uhr.", "Gut."]],
    ["今天有两件事。第一件是牙医。", ["今天有两件事。", "第一件是牙医。"]],
    ["आज दो काम हैं। पहला बैंक है।", ["आज दो काम हैं।", "पहला बैंक है।"]],
    [
      "Today:\n\n- The bank\n- The dentist, at 3 p.m. sharp\n",
      ["Today:", "The bank", "The dentist, at 3 p.m. sharp"],
    ],
    [
      "| Task | Due |\n|---|---|\n| Call. Now. | 2027-01-02 |",
      ["Task, Due", "Call. Now., 2027-01-02"],
    ],
    ["Run this:\n```\nrm. -r x\n```\nThen stop.", ["Run this:", "Then stop."]],
    ["**Bold.** Next.", ["Bold.", "Next."]],
    ["", []],
  ])("%s", (text, each) => expect(sentencesOf(text)).toEqual(each));

  it("come as soon as they are whole, and each once", () => {
    const sentences = new Sentences();
    const said: string[][] = [];
    const whole = "The dentist [E1] is on 2027-01-05. [T1] The bank is due today! And";
    for (let to = 1; to <= whole.length; to += 1) {
      const now = sentences.next(whole.slice(0, to));
      if (now.length) said.push(now.map((sentence) => sentence.text));
    }
    expect(said).toEqual([["The dentist is on 2027-01-05."], ["The bank is due today!"]]);
    expect(sentences.next(whole, true)).toEqual([{ text: "And", tone: null }]);
    expect(sentences.next(whole, true)).toEqual([]);
  });

  it("are each said in the tone that stands in front of them, or in them", () => {
    const whole = "Good news. You're free.\n- The bank wrote. Sorry, the dentist is ill.";
    const at = (word: string) => whole.indexOf(word);
    const tones = [
      { at: 0, tone: "warm" as const },
      { at: 0, tone: "cheerful" as const },
      // Behind the line before it, where a model may put it.
      { at: at("\n-"), tone: "serious" as const },
      { at: at("the dentist"), tone: "apologetic" as const },
    ];
    const expected = [
      { text: "Good news.", tone: "cheerful" },
      { text: "You're free.", tone: null },
      { text: "The bank wrote.", tone: "serious" },
      { text: "Sorry, the dentist is ill.", tone: "apologetic" },
    ];
    expect(new Sentences().next(whole, true, tones)).toEqual(expected);
    // The same while it is written. A tone comes before the words behind it.
    const sentences = new Sentences();
    const said = [];
    for (let to = 1; to <= whole.length; to += 1) {
      const there = tones.filter((t) => t.at < to);
      said.push(...sentences.next(whole.slice(0, to), to === whole.length, there));
    }
    expect(said).toEqual(expected);
  });
});
