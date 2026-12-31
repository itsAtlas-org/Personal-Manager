// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import { test } from "node:test";
import { listener, sentence } from "../ui/words.js";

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
