// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import { test } from "node:test";
import { listOf, listener, sentence } from "../ui/words.js";

/** Lets it hear a list of [milliseconds, kind, text]. */
const after = (...all) => {
  const ear = listener();
  for (const [at, kind, text] of all) ear.hear({ kind, text }, at);
  return ear.text();
};

test("a sentence grows and is settled", () => {
  assert.equal(
    after(
      [0, "partial", "buy"],
      [200, "partial", "buy oat"],
      [400, "partial", "buy oat milk"],
      [900, "piece", "Buy oat milk"],
    ),
    "Buy oat milk",
  );
});

test("a pause ends a piece, and the next one is added", () => {
  assert.equal(
    after(
      [0, "partial", "buy oat milk"],
      [900, "piece", "Buy oat milk."],
      [2500, "partial", "and"],
      [2700, "partial", "and two lemons"],
      [3300, "piece", "and two lemons"],
    ),
    "Buy oat milk. and two lemons",
  );
});

test("a recogniser that begins again without saying so loses nothing", () => {
  const heard = [
    [0, "partial", "remind me to call the dentist"],
    [1500, "partial", "on"],
    [1700, "partial", "on Thursday"],
    [3500, "partial", "on Thursday"],
  ];
  assert.equal(after(...heard), "remind me to call the dentist on Thursday");
  // Its last word is for the second half only.
  assert.equal(
    after(...heard, [4000, "piece", "on Thursday"]),
    "remind me to call the dentist on Thursday",
  );
  // Or for everything.
  assert.equal(
    after(...heard, [4000, "piece", "Remind me to call the dentist on Thursday."]),
    "Remind me to call the dentist on Thursday.",
  );
});

test("a new sentence that begins like the last one isn't a shorter guess", () => {
  assert.equal(
    after([0, "partial", "buy milk"], [2000, "partial", "buy"], [2200, "partial", "buy bread"]),
    "buy milk buy bread",
  );
});

test("a better guess replaces the last one", () => {
  assert.equal(after([0, "partial", "by oat"], [150, "partial", "buy oat milk"]), "buy oat milk");
  assert.equal(after([0, "partial", "I need to go"], [150, "partial", "I need two"]), "I need two");
});

test("an error keeps what was heard", () => {
  assert.equal(
    after([0, "partial", "one two three"], [600, "piece", null], [2000, "partial", "four"]),
    "one two three four",
  );
  assert.equal(after([0, "piece", null]), "");
});

test("a sentence", () => {
  assert.equal(sentence(" buy  oat milk"), "Buy oat milk.");
  assert.equal(sentence("Really?"), "Really?");
  assert.equal(sentence("  "), "");
});

// What an on-device recogniser does at pauses: it goes on with the last sentences, and leaves out the others.
test("what is said again after a pause stands there once", () => {
  assert.equal(
    after(
      [0, "partial", "Here's a shopping list"],
      [
        1200,
        "partial",
        "Here's a shopping list, Eggs, Milk Cheesecake, Uh, chocolate cake for my birthday",
      ],
      [
        2600,
        "partial",
        "Here's a shopping list, Eggs, Milk Cheesecake, Uh, chocolate cake for my birthday, Some cleaning supplies like",
      ],
      [
        3800,
        "partial",
        "Eggs, Milk Cheesecake, Uh chocolate cake for my birthday. Some cleaning supplies like a bathroom",
      ],
      [4900, "partial", "For my birthday. Some cleaning supplies like a bathroom cleaner"],
      [6100, "partial", "Some"],
      [6200, "partial", "Some cleaning supplies like a bathroom cleaner Toothbrush"],
      [7300, "piece", "Some cleaning supplies like a bathroom cleaner Toothbrush Toothpaste"],
    ),
    "Here's a shopping list, Eggs, Milk Cheesecake, Chocolate cake For my birthday. Some cleaning supplies like a bathroom cleaner Toothbrush Toothpaste",
  );
  // The same after it said that it was done.
  assert.equal(
    after(
      [0, "piece", "number two we do this. Um the three we do this."],
      [900, "partial", "Um, the three we do this And number four"],
      [1500, "piece", "Um, the three we do this And number four, we do this"],
    ),
    "number two we do this. Um, the three we do this And number four, we do this".replace(
      "Um, the",
      "The",
    ),
  );
});

test("two things that are nearly the same are two", () => {
  for (const [a, b] of [
    ["call Ben about the old boat today", "call Ann about the old boat today"],
    ["number two we do this", "number three we do this"],
    ["buy milk", "milk chocolate"],
  ])
    assert.equal(after([0, "piece", a], [2000, "piece", b]), `${a} ${b}`);
});

/** The list out of a list of [milliseconds, words so far]. */
const listed = (...all) => {
  const ear = listener("en-GB");
  for (const [at, text] of all) ear.hear({ kind: "partial", text }, at);
  ear.hear({ kind: "piece", text: all.at(-1)[1] }, all.at(-1)[0] + 900);
  return ear.list();
};

test("a pause begins a new line, but not in the middle of a thought", () => {
  const l = listed(
    [0, "here's a shopping list"],
    [1200, "here's a shopping list eggs"],
    [2400, "here's a shopping list eggs milk"],
    [3600, "here's a shopping list eggs milk uh"],
    [3800, "here's a shopping list eggs milk uh chocolate cake"],
    [5000, "here's a shopping list eggs milk uh chocolate cake for my birthday"],
    [
      6200,
      "here's a shopping list eggs milk uh chocolate cake for my birthday some cleaning supplies like",
    ],
    [
      7600,
      "here's a shopping list eggs milk uh chocolate cake for my birthday some cleaning supplies like a bathroom cleaner",
    ],
    [
      8900,
      "here's a shopping list eggs milk uh chocolate cake for my birthday some cleaning supplies like a bathroom cleaner toothbrush",
    ],
    [
      9999,
      "here's a shopping list eggs milk uh chocolate cake for my birthday some cleaning supplies like a bathroom cleaner toothbrush toothpaste",
    ],
  );
  assert.deepEqual(l, {
    title: "Shopping list",
    items: [
      "Eggs",
      "Milk",
      "Chocolate cake for my birthday",
      "Some cleaning supplies like a bathroom cleaner",
      "Toothbrush",
      "Toothpaste",
    ],
    sure: true,
  });
});

test("spoken numbers begin a new line, also one that was misheard", () => {
  const ear = listener("en");
  ear.hear({
    kind: "piece",
    text: "let's do a checklist. So number one, paint the door, twice. Number two call Ben. Um the three sweep the yard. And number four, rest",
  });
  assert.deepEqual(ear.list(), {
    title: "Checklist",
    items: ["Paint the door, twice", "Call Ben", "Sweep the yard", "Rest"],
    sure: true,
  });
  assert.deepEqual(listOf("First of all buy three eggs, second bake them and finally eat").items, [
    "Buy three eggs",
    "Bake them",
    "Eat",
  ]);
  assert.deepEqual(listOf("Number 1 buy bread, three eggs. Number 2 sleep").items, [
    "Buy bread, three eggs",
    "Sleep",
  ]);
});

test("commas, sentences and the last and", () => {
  const items = (s) => listOf(s).items;
  assert.deepEqual(items("Eggs, oat milk and bread."), ["Eggs", "Oat milk", "Bread"]);
  assert.deepEqual(items("Eggs, fish and chips"), ["Eggs", "Fish and chips"]);
  assert.deepEqual(items("Call Ben. Order cleats and then sweep"), [
    "Call Ben",
    "Order cleats",
    "Sweep",
  ]);
  assert.deepEqual(items("Eggs next item milk"), ["Eggs", "Milk"]);
  assert.deepEqual(listOf("My packing list is socks, a hat"), {
    title: "Packing list",
    items: ["Socks", "A hat"],
    sure: true,
  });
  assert.deepEqual(listOf("Call Ben about the list"), {
    title: "",
    items: ["Call Ben about the list"],
    sure: false,
  });
  assert.deepEqual(listOf(""), { title: "", items: [], sure: false });
});

test("um is a word in other languages", () => {
  const ear = listener("de-DE");
  ear.hear({ kind: "piece", text: "Um acht zum Arzt, er wartet" });
  assert.equal(ear.text(), "Um acht zum Arzt, er wartet");
});
