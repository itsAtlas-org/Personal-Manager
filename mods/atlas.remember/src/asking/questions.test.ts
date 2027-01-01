// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a model gets and what is made of its answer. It gets the words of the document and nothing else: PM lets this
// mod see what the person picked about people on the promise that no model ever does (INVARIANTS.md, I-40).

import { afterEach, describe, expect, it } from "vitest";
import { connectPm } from "../lib/pm";
import { memoryPm, refuse, type MemoryPm } from "../testing";
import { findQuestions, PARTS_MOST, partsOf } from "./questions";

afterEach(() => connectPm(null));

const asking = (online = false) => ({
  online,
  onProgress: () => {},
  signal: new AbortController().signal,
});
const answering = (text: string): Promise<MemoryPm> =>
  memoryPm({ answers: { "ai.complete": { text } } });

it("asks a model on this computer, with the text as something to read", async () => {
  const pm = await answering(
    'Here: {"questions": [{"question": "What is **H2O**?", "answer": "Water"}, {"question": "", "answer": "x"}]}',
  );
  expect(await findQuestions("H2O is water.", asking())).toEqual({
    drafts: [{ front: "What is **H2O**?", back: "Water" }],
    why: null,
  });
  const args = pm.of("ai.complete")[0].args as { messages: { role: string; content: string }[] };
  expect(args).toMatchObject({ only: "this-computer" });
  expect(args.messages.map(({ role }) => role)).toEqual(["system", "user"]);
  expect(args.messages[0].content).not.toContain("H2O");
  expect(args.messages[1].content).toBe("The text:\n\nH2O is water.");
  await findQuestions("H2O is water.", asking(true));
  expect(pm.of("ai.complete")[1].args).not.toHaveProperty("only");
});

it("says why when nothing could be read, and lets PM's refusal through", async () => {
  await answering("I can't help with that.");
  expect((await findQuestions("Words.", asking())).why).toMatch(/couldn't be read/);
  const pm = await answering("");
  pm.answer("ai.complete", refuse("MOD-5004", "No model here."));
  await expect(findQuestions("Words.", asking())).rejects.toThrow("No model here.");
});

it("cuts a long text between two lines, and stops at a few parts", () => {
  const text = Array.from({ length: 3000 }, (_, n) => `line number ${n}`).join("\n");
  const parts = partsOf(text);
  expect(parts).toHaveLength(PARTS_MOST);
  for (const part of parts) expect(part).toMatch(/^line number \d+\n[^]*\nline number \d+$/);
  expect(partsOf("  ")).toEqual([]);
});

describe("nothing about people gets to a model", () => {
  const SOURCES = import.meta.glob("../**/*.{ts,tsx}", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;
  const code = Object.entries(SOURCES).filter(([path]) => !/\.test\.tsx?$/.test(path));
  const naming = (word: string) =>
    code
      .filter(([, text]) => text.includes(word))
      .map(([path]) => path.replace(/^\.\.\//, ""))
      .sort();

  it("one file asks, one place uses it, and neither knows a set or a person", () => {
    expect(naming("ai.complete")).toEqual(["lib/pm.ts"]);
    expect(naming("askModel")).toEqual(["./ask.ts", "lib/pm.ts"]);
    expect(naming("askEach")).toEqual(["./ask.ts", "./questions.ts"]);
    expect(naming("findQuestions")).toEqual(["./questions.ts", "components/TakeDialog.tsx"]);
    const text = (name: string) => code.find(([path]) => path.endsWith(name))?.[1] ?? "";
    for (const name of ["asking/ask.ts", "/ask.ts", "/questions.ts", "/TakeDialog.tsx"]) {
      expect(text(name)).not.toMatch(
        /recall\/(types|cards|store|dates|change)"|peoplePick|\bdecks?\b/,
      );
    }
  });
});
