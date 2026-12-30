// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Find and replace, and the length of a text, on the page and in the Markdown.

import type { Command, EditorState } from "prosemirror-state";
import { describe, expect, it } from "vitest";

import { countMarkdown, countPage, countText, sayWords } from "./count";
import { COMMANDS, editorState } from "./editing";
import { finding, goToSpot, replaceSpots, setQuery, spotFrom, spotsIn } from "./find";
import { openRich } from "./open";
import { serializeMarkdown } from "./serialize";

const any = (words: string) => ({ words, matchCase: false });

function on(text: string) {
  const { doc, source } = openRich(text)!;
  let state: EditorState = editorState(doc);
  return {
    run(...commands: Command[]) {
      for (const command of commands) command(state, (tr) => (state = state.apply(tr)));
      return this;
    },
    spots: () => finding.getState(state)?.spots ?? [],
    chosen: () => state.doc.textBetween(state.selection.from, state.selection.to, "|"),
    at: () => state.selection.from,
    text: () => serializeMarkdown(state.doc, source),
  };
}

describe("finding", () => {
  it("takes the words as they are, in small and capital letters unless asked", () => {
    expect(spotsIn("Bed, bed", any("bed"))).toEqual([
      { from: 0, to: 3 },
      { from: 5, to: 8 },
    ]);
    expect(spotsIn("Bed, bed", { words: "bed", matchCase: true })).toHaveLength(1);
    expect(spotsIn("a.c abc (x)", any("a.c"))).toHaveLength(1);
    for (const odd of ["(", "[a-", "\\", "a/b", "{2}", "$^", "x-y"]) {
      expect(spotsIn(`one ${odd} two`, any(odd))).toEqual([{ from: 4, to: 4 + odd.length }]);
    }
    expect(spotsIn("one", any(""))).toEqual([]);
  });

  it("goes on from the selection, and round the end", () => {
    const spots = spotsIn("a b a b a", any("a"));
    expect(spotFrom(spots, { from: 0, to: 0 }, 0)).toEqual({ from: 0, to: 1 });
    expect(spotFrom(spots, { from: 0, to: 1 }, 1)).toEqual({ from: 4, to: 5 });
    expect(spotFrom(spots, { from: 8, to: 9 }, 1)).toEqual({ from: 0, to: 1 });
    expect(spotFrom(spots, { from: 0, to: 1 }, -1)).toEqual({ from: 8, to: 9 });
    expect(spotFrom([], { from: 0, to: 0 }, 1)).toBeNull();
  });

  it("finds words with formatting inside them, in lists and in tables, never across blocks", () => {
    const page = on("a w**or**d\n\n- word\n\n| word |\n| --- |\n| x |\n\nwo\n\nrd");
    page.run(setQuery(any("word")));
    expect(page.spots()).toHaveLength(3);
    page.run(goToSpot(0));
    expect(page.chosen()).toBe("word");
    const first = page.at();
    page.run(goToSpot(1), goToSpot(1), goToSpot(1));
    expect(page.at()).toBe(first);
  });

  it("keeps up with what is typed, and stops", () => {
    const page = on("one two").run(setQuery(any("one")));
    page.run((state, dispatch) => (dispatch?.(state.tr.insertText("one ", 1)), true));
    expect(page.spots()).toHaveLength(2);
    expect(page.run(setQuery(null)).spots()).toEqual([]);
  });
});

describe("replacing", () => {
  it("changes the one chosen, or all of them in one step, and keeps how they look", () => {
    const text = "red and **red** and Red";
    const page = on(text).run(setQuery(any("red")));
    // None is chosen yet.
    expect(page.run(replaceSpots("blue", false)).text()).toBe(text);
    page.run(goToSpot(1), goToSpot(1), replaceSpots("blue", false));
    expect(page.text()).toBe("red and **blue** and Red");
    page.run(replaceSpots("green", true));
    expect(page.text()).toBe("green and **blue** and green");
    expect(page.run(COMMANDS.undo).text()).toBe("red and **blue** and Red");
  });

  it("with nothing takes the words out", () => {
    const page = on("one, one").run(setQuery(any("one")), replaceSpots("", true));
    expect(page.text().trim()).toBe(",");
  });
});

describe("counting", () => {
  it("counts words as Word and Docs do", () => {
    expect(countText("One, two - three's 4")).toEqual({ words: 4, characters: 20 });
    expect(countText("")).toEqual({ words: 0, characters: 0 });
    expect(countText("東京 is big").words).toBe(4);
    expect(countText("a\nb")).toEqual({ words: 2, characters: 2 });
    expect(sayWords(1)).toBe("1 word");
    expect(sayWords(0)).toBe("0 words");
  });

  it("says the same of a page and of its Markdown", () => {
    const text =
      '# Title\n\nSome **bold** <u>words</u>\n\n1. one\n2. two\n\n- [x] done\n\n| a | b |\n| --- | --- |\n| c | d |\n\n<div align="center">\n\nmiddle\n\n</div>';
    expect(countPage(openRich(text)!.doc).words).toBe(12);
    expect(countMarkdown(text).words).toBe(12);
  });
});
