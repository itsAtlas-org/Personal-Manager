// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";

import { meant, picked } from "./meant";

describe("a few words, said while PM waits", () => {
  it.each([
    ["Yes.", "yes"],
    ["Yes, please.", "yes"],
    ["Okay, go ahead!", "yes"],
    ["Yes, do it.", "yes"],
    ["Yes, do that, please", "yes"],
    ["All right.", "yes"],
    ["Great, thanks", "yes"],
    ["That’s right", "yes"],
    ["Ja, mach das bitte.", "yes"],
    ["जी हाँ।", "yes"],
    ["好的，可以。", "yes"],
    ["Okay, thank you.", "yes"],
    ["No, thank you.", "no"],
    ["Don't do that.", "no"],
    ["Nein, lieber nicht.", "no"],
    ["नहीं", "no"],
    ["不用了，谢谢。", "no"],
    ["Undo that", "undo"],
    ["Mach das rückgängig.", "undo"],
    ["撤销", "undo"],
    ["That's all, bye.", "bye"],
    ["Okay, bye.", "bye"],
    ["No, that's all.", "bye"],
    ["No thanks, that's all.", "bye"],
    ["好的，再见。", "bye"],
    ["No, stop.", "stop"],
    ["Tschüss!", "bye"],
    ["再见", "bye"],
    ["Stop.", "stop"],
    ["Hör auf!", "stop"],
    ["停！", "stop"],
    ["Hold on…", "wait"],
    ["嗯", "wait"],
    ["Yes, no.", null],
    ["Moment mal", "wait"],
    ["Thank you very much.", "thanks"],
    ["谢谢！", "thanks"],
    // A line for the assistant, whatever it begins with.
    ["Yes, and add a task for Friday", null],
    ["No meetings on Friday, are there?", null],
    ["Stop the newsletter from Acme", null],
    ["Is that right?", null],
    ["好的天气怎么样", null],
    ["Please", null],
    ["…", null],
    ["", null],
  ])("%s", (text, what) => expect(meant(text)).toBe(what));
});

describe("one of several", () => {
  const tasks = ["Call the bank", "Call Sam about the flat", "Write to the bank"];

  it.each([
    ["The first one, please.", 0],
    ["Number two", 1],
    ["3", 2],
    ["the last one", 2],
    ["Das zweite bitte", 1],
    ["दूसरा वाला", 1],
    ["第三个", 2],
    ["最后一个", 2],
    ["The one with Sam.", 1],
    ["write to the bank", 2],
    // Two of them have it.
    ["the bank", null],
    ["The fifth one", null],
    ["Call Anna instead", null],
    ["", null],
  ])("%s", (text, at) => expect(picked(text, tasks)).toBe(at));

  it("isn't counted by a time of day", () => {
    const events = [
      "Dentist, Tue 5 Jan, 3:00",
      "Dentist, Wed 6 Jan, 10:30",
      "Call, Thu 7 Jan, 9:00",
    ];
    expect(picked("The one at 3", events)).toBe(0);
    expect(picked("the one on Wednesday", events)).toBe(1);
  });

  it("is what a button says", () => {
    const two = ["Search the web", "Answer from PM"];
    expect(picked("the web", two)).toBe(0);
    expect(picked("From PM", two)).toBe(1);
    expect(picked("search for cafés in Rome", two)).toBeNull();
    expect(picked("网上", ["在网上搜索", "从 PM 回答"])).toBe(0);
  });
});
