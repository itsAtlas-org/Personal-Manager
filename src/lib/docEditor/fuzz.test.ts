// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Made-up documents, edited at random by the real editor (fuzz.ts): what is saved is what the page shows,
// and what nobody touched is as it was (#1135). The same few hundred each time. For a long run:
//
//   VITE_FUZZ_FROM=1 VITE_FUZZ_RUNS=20000 npx --no-install vitest run src/lib/docEditor/fuzz.test.ts
//
// And first, that it sees a fault when there is one: for a while it compared nothing, and found nothing.

import { describe, expect, it } from "vitest";

import { writeChecked } from "./check";
import { type Edit, madeUpCase, type Outcome, runCase, shrink } from "./fuzz";

const FROM = Number(import.meta.env.VITE_FUZZ_FROM ?? 1);
const RUNS = Number(import.meta.env.VITE_FUZZ_RUNS ?? 400);

const at = (what: Partial<Edit>): Edit => ({
  do: "type",
  arg: "x",
  block: 0,
  at: 0,
  to: -1,
  ...what,
});

describe("the fuzzer", () => {
  /** Saves something else than it was asked to, and says nothing. */
  const faulty =
    (fault: (text: string) => string): typeof writeChecked =>
    (doc, source) => ({ text: fault(writeChecked(doc, source).text), misread: null });

  const TEXT = [
    "One *two* [three](https://example.org) `four`.",
    "* a\n* [x] b",
    "| A | B |\n|---|--:|\n| 1 | 2 |",
    "<div>\nraw\n</div>",
    "See [it][ref] and <b>this</b>.",
    "[ref]: https://example.org/2",
    "A ![cat](cat.png) and a note[^1].",
    "[^1]: The note",
    "[oth]: https://example.org/4",
    "Last",
  ].join("\n\n");

  it("finds a right save right", () => {
    expect(runCase(TEXT, [at({})])).toMatchObject({ outcome: "fine", text: `x${TEXT}` });
  });

  // There is Markdown shown as text in the document, and a definition: once, either was enough for it to
  // compare nothing at all.
  it.each([
    ["a letter lost", "One", "Oe"],
    ["italics lost", "*two*", "two"],
    ["another address", "example.org)", "example.com)"],
    ["code made words", "`four`", "\\`four\\`"],
    ["a tick taken off", "[x] b", "[ ] b"],
    ["an item lost", "* a\n", ""],
    ["a column turned round", "--:", ":--"],
    ["a cell's words changed", "| 1 |", "| 7 |"],
    ["a tag changed", "<b>", "<i>"],
    ["a block of HTML changed", "raw", "rare"],
    ["a definition changed", "org/2", "org/3"],
    ["a block lost", "\n\nLast", ""],
    ["two run together", "</div>\n\n", "</div>\n"],
    ["a definition nobody wrote", "\n\nLast", "\n\nLast\n\n[z]: https://example.org"],
    ["a reference made words", "[it][ref]", "it"],
    // The page shows these as they are written, so the words are the same either way.
    ["a reference made the words it is written with", "[it][ref]", "\\[it][ref]"],
    ["a reference to something else", "[it][ref]", "[it][oth]"],
    ["an image made words", "![cat]", "\\![cat]"],
    ["another image", "cat.png", "dog.png"],
    ["a footnote mark made words", "[^1]", "\\[^1]"],
  ])("finds %s wrong", (_what, from, to) => {
    const { outcome } = runCase(
      TEXT,
      [at({})],
      faulty((text) => text.replace(from, to)),
    );
    expect(outcome).toBe("wrong");
  });

  it.each([
    ["a footnote mark", "[^1]"],
    ["a reference", "[the report][ref]"],
    ["an image", "![cat](cat.png)"],
  ])("finds %s wrong that an address took in", (_what, piece) => {
    const text = `Read https://example.org/q3 ${piece} today.\n\n[^1]: The report\n\n[ref]: https://d.io`;
    // Backspace after the second space.
    const joined = at({ do: "close", at: 0.4 });
    const right = runCase(text, [joined]);
    expect(right.outcome).toBe("fine");
    expect(right.text).toContain(`<https://example.org/q3>${piece}`);
    const bare = faulty((saved) => saved.replace(/<(https:[^>]*)>/, "$1"));
    expect(runCase(text, [joined], bare).outcome).toBe("wrong");
  });

  it("knows a reference by a definition that ended up in code nothing closes", () => {
    // Pasted in front of the definition, on its line: the last fence has words after it, so it is code.
    const paste = at({ do: "paste", arg: "```\ncode\n```", block: 0.9 });
    const text = "See [it][ref].\n\n[ref]: https://example.org";
    const saved = "See [it][ref].\n\n```\ncode\n```[ref]: https://example.org";
    expect(runCase(text, [paste])).toMatchObject({ outcome: "told", text: saved });
    // It is told, as the reference has nothing to stand for any more. The words on it are right.
    const same = faulty((written) => written);
    expect(runCase(text, [paste], same)).toMatchObject({ outcome: "fine", text: saved });
  });

  it("finds a block nobody touched written another way", () => {
    const bullets = faulty((text) => text.replace(/^\* /gm, "- "));
    expect(runCase(TEXT, [at({})], bullets).outcome).toBe("touched");
  });

  it("knows the other ways a case can come out", () => {
    const outcome = (text: string, edit: Partial<Edit>) => runCase(text, [at(edit)]).outcome;
    expect(outcome(`| A |\n|---|${"\n| 1 |".repeat(1200)}`, {})).toBe("plain");
    expect(outcome("a", { do: "tick" })).toBe("unchanged");
    expect(outcome("<!-- a -->\n\nb", { do: "key", arg: "Backspace", at: 1 })).toBe("told");
    expect(outcome("- [ ] <!-- --> a", { do: "button", arg: "bullet" })).toBe("tags");
    // (No such button.)
    expect(outcome("a", { do: "button", arg: "none" })).toBe("threw");
    // A list the editor can't draw where it stands, and can where the list above it, written afresh, puts
    // it. The reader has it the same.
    const deep = " * (see\n three\n  >| | |\n  >| --: | :-- ";
    expect(outcome(deep, { do: "button", arg: "strike", at: 0.4, to: 0.2 })).toBe("half");
    // Written right the first time; what came out in the end was put another way, and says the same.
    const other = faulty((text) => text.replace("One", "O&#110;e"));
    expect(runCase(TEXT, [at({})], other).outcome).toBe("repaired");
  });
});

it("saves what the page shows, whatever was done to it", { timeout: 30 * 60_000 }, () => {
  const count: Partial<Record<Outcome, number>> = {};
  const wrong: string[] = [];
  for (let seed = FROM; seed < FROM + RUNS; seed++) {
    const { text, edits } = madeUpCase(seed);
    const { outcome } = runCase(text, edits);
    count[outcome] = (count[outcome] ?? 0) + 1;
    if (!["wrong", "touched", "threw"].includes(outcome) || wrong.length > 9) continue;
    const least = shrink(text, edits, outcome);
    const { page, text: saved, why } = runCase(least.text, least.edits);
    wrong.push(JSON.stringify({ seed, outcome, ...least, page, saved, why }, null, 1));
  }
  const all = JSON.stringify(count);
  if (RUNS > 400) console.log(`${RUNS} made-up documents: ${all}`);
  expect(wrong).toEqual([]);
  const sum = (...some: Outcome[]) => some.reduce((n, o) => n + (count[o] ?? 0), 0);
  // Nearly all that were written were compared, twice. Were many not, "nothing wrong" would say little.
  expect(sum("fine", "repaired"), all).toBeGreaterThan(RUNS * 0.8);
  expect(sum("half", "tags", "plain"), all).toBeLessThan(3 + RUNS / 100);
  // The check (check.ts) is for what nobody has thought of. Were it to have much to do, or to tell people
  // much that it can't, the writing itself has gone wrong somewhere.
  expect(sum("repaired", "told"), all).toBeLessThan(3 + RUNS / 100);
});
