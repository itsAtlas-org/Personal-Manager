// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Another text brought onto the page that is open: it is that text to the letter, and the cursor and Undo
// stay where they were.

import { undo } from "prosemirror-history";
import { TextSelection } from "prosemirror-state";
import { describe, expect, it } from "vitest";

import { bringTo } from "./bring";
import { editorState } from "./editing";
import { madeUp, random } from "./fuzz";
import { openRich } from "./open";
import { serializeMarkdown } from "./serialize";

const open = (text: string) => editorState(openRich(text)!.doc);
/** The cursor in front of `word`. */
function at(text: string, word: string) {
  const state = open(text);
  let pos = -1;
  state.doc.descendants((node, here) => {
    const found = node.text?.indexOf(word) ?? -1;
    if (pos < 0 && found >= 0) pos = here + found;
  });
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
}
const after = (state: ReturnType<typeof open>) =>
  state.doc.textBetween(
    state.selection.from,
    Math.min(state.doc.content.size, state.selection.from + 5),
  );

describe("what came from the original", () => {
  const WAS = "# Plan\n\nWe meet at nine.\n\n- seeds\n- a spade\n\nThe end.";

  it.each([
    ["another paragraph", "nine.", "ten, or so."],
    ["the one the cursor is in", "The end", "So: The end"],
    ["a new one before it", "- seeds", "Bring this:\n\n- seeds"],
    ["one that went", "We meet at nine.\n\n", ""],
    ["a new item", "- a spade", "- a rake\n- a spade"],
  ])("leaves the cursor where it is: %s", (_, from, to) => {
    const text = WAS.replace(from, to);
    const parsed = openRich(text)!;
    const next = bringTo(at(WAS, "end."), parsed)!;
    expect(after(next)).toBe("end.");
    expect(serializeMarkdown(next.doc, parsed.source)).toBe(text);
  });

  it("is no step of Undo, and what was typed before still is", () => {
    const typed = at(WAS, "end.");
    const mine = typed.apply(typed.tr.insertText("very "));
    const parsed = openRich(WAS.replace("nine", "ten").replace("end.", "very end."))!;
    let next = bringTo(mine, parsed)!;
    undo(next, (tr) => (next = next.apply(tr)));
    expect(next.doc.textContent).toContain("The end.");
    expect(next.doc.textContent).toContain("at ten.");
  });

  // 300 pairs, in six tests: in one they took longer than a test may on a busy computer.
  it.each([0, 50, 100, 150, 200, 250])(
    "is the text it was given, whatever the two are: from %i",
    (first) => {
      for (let seed = first; seed < first + 50; seed++) {
        const [was, now] = [madeUp(random(seed)), madeUp(random(seed + 1000))];
        const parsed = openRich(now);
        if (!parsed || !openRich(was)) continue;
        const next = bringTo(open(was), parsed);
        if (next) expect(serializeMarkdown(next.doc, parsed.source)).toBe(now);
      }
    },
  );
});
