// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor's commands, keys and paste (#1135), each on a document written as Markdown and
// read back as Markdown.

import { type Command, type EditorState, NodeSelection, TextSelection } from "prosemirror-state";
import { CellSelection } from "prosemirror-tables";
import type { DecorationSet } from "prosemirror-view";
import { Slice } from "prosemirror-model";
import { beforeEach, describe, expect, it } from "vitest";

import { copiedText, pastedSlice, rememberCopy } from "./clipboard";
import {
  changePicture,
  COMMANDS,
  editorState,
  fitting,
  formatState,
  insertPictures,
  linkAt,
  linkTarget,
  openLinkPanel,
  pictureSelected,
  removeLink,
  setColour,
  setLink,
} from "./editing";
import { Page } from "./fuzz";
import { backspaceInList, enterInList, liftItem, sinkItem, toggleTick } from "./lists";
import { openRich } from "./open";
import type { Source } from "./parse";
import { isPicture } from "./picture";
import { serializeMarkdown } from "./serialize";
import {
  arrowInTable,
  deleteSelectedTable,
  enterInTable,
  insertTable,
  TABLE_COMMANDS,
  tabInTable,
} from "./tables";

/** A document with the cursor where `‸` stands, or a selection between two of them. */
function open(text: string): { state: EditorState; source: Source } {
  // Where they stand is read off the marked text; the document is the one without them.
  const at: number[] = [];
  openRich(text)!.doc.descendants((n, pos) => {
    for (let i = 0; i < (n.text?.length ?? 0); i++) {
      if (n.text![i] === "‸") at.push(pos + i - at.length);
    }
  });
  const { doc, source } = openRich(text.split("‸").join(""))!;
  const state = editorState(doc);
  if (!at.length) return { state, source };
  const selection = TextSelection.create(doc, at[0], at[1] ?? at[0]);
  return { state: state.apply(state.tr.setSelection(selection)), source };
}

function run(text: string, ...commands: Command[]): string {
  const { state, source } = open(text);
  let now = state;
  for (const command of commands) {
    expect(command(now, (tr) => (now = now.apply(tr)))).toBe(true);
  }
  return serializeMarkdown(now.doc, source);
}

const type =
  (words: string): Command =>
  (state, dispatch) => {
    dispatch?.(state.tr.insertText(words));
    return true;
  };

describe("formatting", () => {
  it("puts marks round the words selected, and takes them off again", () => {
    expect(run("one ‸two‸ three", COMMANDS.bold)).toBe("one **two** three");
    expect(run("one ‸two‸ three", COMMANDS.italic)).toBe("one *two* three");
    expect(run("one ‸two‸ three", COMMANDS.strike)).toBe("one ~~two~~ three");
    expect(run("one ‸two‸ three", COMMANDS.code)).toBe("one `two` three");
    expect(run("one ‸two‸ three", COMMANDS.bold, COMMANDS.bold)).toBe("one two three");
  });

  it("puts on the rest of what Google Docs and Word have, each a tag in the Markdown", () => {
    const two = "one ‸two‸ three";
    expect(run(two, COMMANDS.underline)).toBe("one <u>two</u> three");
    expect(run(two, COMMANDS.sub)).toBe("one <sub>two</sub> three");
    expect(run(two, COMMANDS.sup)).toBe("one <sup>two</sup> three");
    expect(run(two, setColour("highlight", null))).toBe("one <mark>two</mark> three");
    expect(run(two, setColour("highlight", "#a8dab5"))).toBe(
      'one <mark style="background-color:#a8dab5">two</mark> three',
    );
    const red = 'one <span style="color:#c5221f">two</span> three';
    expect(run(two, setColour("colour", "#1967d2"), setColour("colour", "#c5221f"))).toBe(red);
    expect(run(two, setColour("colour", "#c5221f"), setColour("colour", "none"))).toBe(
      "one two three",
    );
  });

  it("says which colours are there, also for what is typed next", () => {
    const { state } = open('a <span style="color:#c5221f"><mark>‸b‸</mark></span> c');
    expect(formatState(state)).toMatchObject({ colour: "#c5221f", highlight: null });
    let now = open("a‸").state;
    expect(formatState(now)).toMatchObject({ colour: "none", highlight: "none" });
    setColour("colour", "#1967d2")(now, (tr) => (now = now.apply(tr)));
    expect(formatState(now).colour).toBe("#1967d2");
    expect(run("a‸", setColour("colour", "#1967d2"), type("b"))).toBe(
      'a<span style="color:#1967d2">b</span>',
    );
  });

  it("takes all of it off again, and leaves the link", () => {
    expect(run("‸**a** <u>b</u> <mark>c</mark> [*d*](https://x.org)‸", COMMANDS.clear)).toBe(
      "a b c [d](https://x.org)",
    );
    expect(COMMANDS.clear(open("‸a‸").state)).toBe(false);
  });

  it("sets a paragraph, a heading or a table's column to a side, and nothing in a list", () => {
    const middle = '<div align="center">\n\nwords\n\n</div>';
    expect(run("wo‸rds", COMMANDS.center)).toBe(middle);
    expect(run("wo‸rds", COMMANDS.center, COMMANDS.left)).toBe("words");
    expect(run("wo‸rds", COMMANDS.center, COMMANDS.h4)).toBe(middle.replace("words", "#### words"));
    expect(run("| a‸ | b |\n| --- | --- |\n| 1 | 2 |", COMMANDS.right)).toMatch(/\| -+: \| -+ \|/);
    expect(COMMANDS.justify(open("| a‸ |\n| --- |").state)).toBe(false);
    expect(COMMANDS.center(open("- a‸").state)).toBe(false);
  });

  it("holds more on a page that isn't saved as Markdown", () => {
    let state = editorState(open("- one").state.doc, { markdown: false });
    expect(COMMANDS.center(state, (tr) => (state = state.apply(tr)))).toBe(true);
    expect(state.doc.firstChild!.firstChild!.firstChild!.attrs.align).toBe("center");
  });

  it("makes a heading of a paragraph, and back", () => {
    expect(run("Ti‸tle\n\nText", COMMANDS.h2)).toBe("## Title\n\nText");
    expect(run("## Ti‸tle\n\nText", COMMANDS.h2)).toBe("Title\n\nText");
    expect(run("## Ti‸tle\n\nText", COMMANDS.h1)).toBe("# Title\n\nText");
    expect(run("Ti‸tle", COMMANDS.h6)).toBe("###### Title");
    expect(run("### Ti‸tle", COMMANDS.paragraph)).toBe("Title");
  });

  it("makes a quote, a code block and a line across", () => {
    expect(run("wo‸rds", COMMANDS.quote)).toBe("> words");
    expect(run("> wo‸rds", COMMANDS.quote)).toBe("words");
    expect(run("wo‸rds", COMMANDS.codeBlock)).toBe("```\nwords\n```");
    expect(run("wo‸rds", COMMANDS.rule, type("after"))).toBe("words\n\n---\n\nafter");
  });

  it("keeps the lines of a code block apart when it is one no more, and of a paragraph made one", () => {
    const code = "```\nmake a\n\n  make b‸\nmake c\n```";
    const lines = "make a\\\n\\\n  make b\\\nmake c";
    expect(run(code, COMMANDS.codeBlock)).toBe(lines);
    expect(run(code, COMMANDS.codeBlock, COMMANDS.codeBlock)).toBe(code.replace("‸", ""));
    expect(run(code, COMMANDS.codeBlock, COMMANDS.undo, type("!"))).toBe(code.replace("‸", "!"));
    expect(run("one  \ntwo\nth‸ree", COMMANDS.codeBlock)).toBe("```\none\ntwo three\n```");
    // Every block that is in the selection.
    expect(run("```\na\n‸b\n```\n\nx\\\ny\n\n```\nc\nd‸\n```", COMMANDS.codeBlock)).toBe(
      "a\\\nb\n\nx\\\ny\n\nc\\\nd",
    );
    expect(COMMANDS.codeBlock(open("| a‸ |\n|---|").state)).toBe(false);
  });

  it("offers nothing in code but the code block itself", () => {
    const { state } = open("```\nco‸de\n```");
    const { enabled, pressed, canLink } = formatState(state);
    expect(enabled.bold).toBe(false);
    expect(enabled.bullet).toBe(false);
    expect(enabled.codeBlock).toBe(true);
    expect(pressed.codeBlock).toBe(true);
    expect(canLink).toBe(false);
  });
});

describe("lists", () => {
  it("each button starts a list, changes one to its own kind, and takes it away", () => {
    expect(run("it‸em", COMMANDS.bullet)).toBe("- item");
    expect(run("it‸em", COMMANDS.number)).toBe("1. item");
    expect(run("it‸em", COMMANDS.checkbox)).toBe("- [ ] item");
    expect(run("- it‸em", COMMANDS.checkbox)).toBe("- [ ] item");
    expect(run("- it‸em", COMMANDS.bullet)).toBe("item");
  });

  it("Enter starts the next item, and on an empty one leaves the list", () => {
    expect(run("- one‸", enterInList, type("two"))).toBe("- one\n- two");
    expect(run("- [x] one‸", enterInList, type("two"))).toBe("- [x] one\n- [ ] two");
    expect(run("- one‸", enterInList, enterInList, type("after"))).toBe("- one\n\nafter");
  });

  it("moves an item in under the one above, and out again", () => {
    expect(run("- one\n- tw‸o\n- three", sinkItem)).toBe("- one\n  - two\n- three");
    expect(run("1. one\n2. tw‸o", sinkItem)).toBe("1. one\n   1. two");
    expect(run("- one\n  - tw‸o\n- three", liftItem)).toBe("- one\n- two\n- three");
    expect(sinkItem(open("- on‸e").state)).toBe(false);
  });

  it("ticks the checkbox of the item the cursor is in, and nothing else", () => {
    const text = "* [ ] one\n* [ ] tw‸o\n\n  more of two\n* [x]  three";
    expect(run(text, toggleTick)).toBe("* [ ] one\n* [x] two\n\n  more of two\n* [x]  three");
    expect(toggleTick(open("- pl‸ain").state)).toBe(false);
  });

  it("Backspace at the start of an item takes its marker, not its words", () => {
    expect(run("- one\n- ‸two", backspaceInList)).toContain("two");
    expect(run("- ‸one", backspaceInList)).toBe("one");
  });
});

describe("Markdown shown as text", () => {
  /** The key as the editor hears it, and then `x` where that leaves the cursor. */
  const pressed = (text: string, key: string) => {
    const { state, source } = open(text);
    const page = new Page(state);
    page.key(key);
    page.type("x");
    return serializeMarkdown(page.state.doc, source);
  };

  it.each([
    ["---\ntitle: a\n---\n\n# ‸Head", "Backspace", "---\ntitle: a\n---x\n\n# Head"],
    ["[a]: https://a.io\n\n‸Done.", "Backspace", "[a]: https://a.iox\n\nDone."],
    ["[a]: https://a.io‸\n\nDone.", "Delete", "[a]: https://a.io\n\nxDone."],
    ["One‸\n\n[a]: https://a.io", "Delete", "One\n\nx[a]: https://a.io"],
    ["One\n\n‸[a]: https://a.io", "Backspace", "Onex\n\n[a]: https://a.io"],
    ["<div>\n\n‸One", "Mod-Backspace", "<div>x\n\nOne"],
    // Into and out of an item.
    ["- a\n\n  <div>\n\n‸One", "Backspace", "- a\n\n  <div>x\n\nOne"],
    ["- a\n\n  <div>‸\n- b", "Delete", "- a\n\n  <div>\n- xb"],
    // Out of a list or a quote first, as anywhere.
    ["<div>\n\n- ‸One", "Backspace", "<div>\n\nxOne"],
    ["<div>\n\n> ‸One", "Backspace", "<div>\n\nxOne"],
    ["<div>\n\n---\n\n‸One", "Backspace", "<div>\n\nxOne"],
  ])("is never run together with what stands beside it: %j, %s", (text, key, now) => {
    expect(pressed(text, key)).toBe(now);
  });

  it("is left standing, with an empty block beside it gone", () => {
    const { state, source } = open("<div>\n\n‸a\n\nb");
    const page = new Page(state);
    page.key("Delete");
    page.key("Backspace");
    expect(page.state.doc.childCount).toBe(2);
    page.type("x");
    expect(serializeMarkdown(page.state.doc, source)).toBe("<div>x\n\nb");
  });

  it.each([
    ["<di‸v>\n\none\n\nab‸cd", "<dix\n\ncd"],
    ["ab‸cd\n\n- one\n\n<di‸v>", "abx\n\nv>"],
    ["‸abcd\n\n<di‸v>", "xv>"],
    ["ab‸cd\n\n<div>‸\n\ne", "abx\n\ne"],
  ])("stays a block of its own when what is selected in it and beside it goes: %j", (text, now) => {
    expect(pressed(text, "Backspace")).toBe(now);
    expect(pressed(text, "Delete")).toBe(now);
  });
});

describe("tables", () => {
  const TABLE = "| A | B |\n|---|---|\n| on‸e | two |";

  it("puts a new one in, with the cursor in its first cell", () => {
    expect(run("Text‸", insertTable(3, 3), type("Name"))).toBe(
      "Text\n\n| Name |     |     |\n| ---- | --- | --- |\n|      |     |     |\n|      |     |     |",
    );
  });

  it("adds and removes rows and columns, and leaves the other rows as they were", () => {
    expect(run(TABLE, TABLE_COMMANDS.rowBelow)).toContain("| A | B |\n|---|---|\n| one | two |\n|");
    expect(run(TABLE, TABLE_COMMANDS.deleteCol)).not.toContain("one");
    expect(run(TABLE, TABLE_COMMANDS.deleteTable, type("gone"))).toBe("gone");
    // The header can't be deleted along with the only row under it.
    expect(run(TABLE, TABLE_COMMANDS.deleteRow)).toBe("| A | B |\n|---|---|");
  });

  it("shows the side each column is set to, after a column is added too", () => {
    const sides = (state: EditorState) =>
      state.plugins
        .flatMap((p) => (p.props.decorations?.call(p, state) as DecorationSet | null)?.find() ?? [])
        .map((d) => state.doc.nodeAt(d.from)?.textContent);
    let { state } = open("| L | C | R |\n|:--|:-:|--:|\n| ‸a | b | c |");
    expect(sides(state)).toEqual(["C", "R", "b", "c"]);
    TABLE_COMMANDS.colLeft(state, (tr) => (state = state.apply(tr)));
    expect(sides(state)).toEqual(["C", "R", "b", "c"]);
  });

  it("Tab goes to the next cell, and adds a row after the last", () => {
    expect(run(TABLE, tabInTable, type("2"))).toMatch(/\| one \| 2 +\|$/);
    const more = run(TABLE, tabInTable, tabInTable, type("new"));
    expect(more.split("\n")).toHaveLength(4);
    expect(more.split("\n")[3]).toContain("new");
  });

  it("Enter adds a row, Down leaves the table, and neither changes the rest", () => {
    expect(run(TABLE, enterInTable, type("x")).split("\n")).toHaveLength(4);
    expect(run(TABLE, arrowInTable(1), type("under"))).toBe(
      "| A | B |\n|---|---|\n| one | two |\n\nunder",
    );
  });

  it("keeps a bar typed in a cell", () => {
    const out = run(TABLE, type("|"));
    expect(out).toContain("\\|");
    expect(openRich(out)!.doc.firstChild!.childCount).toBe(2);
  });

  it("removes a table with every cell selected", () => {
    const { state, source } = open(TABLE);
    const last = state.doc.content.size - 2 - "two".length - 2;
    let all = state.apply(state.tr.setSelection(CellSelection.create(state.doc, 2, last)));
    expect(formatState(all).inTable).toBe(true);
    expect(deleteSelectedTable(all, (tr) => (all = all.apply(tr)))).toBe(true);
    expect(serializeMarkdown(all.doc, source)).toBe("");
  });
});

describe("links", () => {
  it("are made, changed and removed whole", () => {
    expect(run("see ‸this‸ now", setLink("this", "https://example.org"))).toBe(
      "see [this](https://example.org) now",
    );
    expect(run("see ‸ now", setLink("", "mailto:a@example.org"))).toBe(
      "see [a@example.org](mailto:a@example.org) now",
    );
    const linked = "see [th‸is](https://example.org) now";
    expect(linkAt(open(linked).state)?.href).toBe("https://example.org");
    expect(run(linked, setLink("that", "https://example.org/2"))).toBe(
      "see [that](https://example.org/2) now",
    );
    expect(run(linked, removeLink)).toBe("see this now");
  });

  /** The cursor goes to the end of the text, for its address say, and something is typed there. */
  const elsewhere: Command = (state, dispatch) => {
    const end = TextSelection.atEnd(state.doc);
    dispatch?.(state.tr.setSelection(end).insertText(" (more)"));
    return true;
  };
  const before: Command = (state, dispatch) => {
    dispatch?.(state.tr.insertText("Now ", 1));
    return true;
  };

  it("go where the panel was opened, wherever the cursor is by then", () => {
    const LINK = "https://example.org";
    const text = "see ‸this‸ now\n\nand [that](https://example.org/2)";
    expect(run(text, openLinkPanel, elsewhere, before, setLink("this", LINK))).toBe(
      "Now see [this](https://example.org) now\n\nand [that](https://example.org/2) (more)",
    );
    const linked = "see [th‸is](https://example.org) now\n\nand [that](https://example.org/2)";
    expect(run(linked, openLinkPanel, elsewhere, before, removeLink)).toBe(
      "Now see this now\n\nand [that](https://example.org/2) (more)",
    );
  });

  it("aren't the one before the words selected, though a cursor at its end is still in it", () => {
    const text = "[a](https://e.example)‸b‸";
    expect(linkAt(open(text).state)).toBeNull();
    expect(run(text, openLinkPanel, setLink("b", "https://f.example"))).toBe(
      "[a](https://e.example)[b](https://f.example)",
    );
    expect(linkAt(open("[a](https://e.example)‸b").state)?.href).toBe("https://e.example");
  });

  /** Take out what stands at `from` to `to`. */
  const without =
    (from: number, to: number): Command =>
    (state, dispatch) => {
      dispatch?.(state.tr.delete(from, to));
      return true;
    };
  const split: Command = (state, dispatch) => {
    dispatch?.(state.tr.split(7));
    return true;
  };

  it.each([
    ["taken out", [without(5, 9)], "see  now"],
    ["taken out and put back", [without(5, 9), COMMANDS.undo], "see this now"],
    ["split over two paragraphs", [split], "see th\n\nis now"],
    ["made code", [COMMANDS.codeBlock], "```\nsee this now\n```"],
  ])("aren't made of words that were %s: the panel goes", (_what, commands, now) => {
    const { state, source } = open("see ‸this‸ now");
    let after = state;
    for (const command of [openLinkPanel, ...commands]) {
      expect(command(after, (tr) => (after = after.apply(tr)))).toBe(true);
    }
    expect(linkTarget(after)).toBeNull();
    expect(serializeMarkdown(after.doc, source)).toBe(now);
  });

  it("can be put back from the open panel after Undo took them off", () => {
    const made = [setLink("this", "https://e.example"), openLinkPanel, COMMANDS.undo];
    const link = "see [this](https://e.example) now";
    expect(run("see ‸this‸ now", ...made)).toBe("see this now");
    expect(run("see ‸this‸ now", ...made, setLink("this", "https://e.example"))).toBe(link);
  });

  it("aren't offered over more than one paragraph, nor in code, by the button or the key", () => {
    for (const text of ["o‸ne\n\ntw‸o", "- o‸ne\n- tw‸o", "```\nco‸de\n```"]) {
      const { state } = open(text);
      expect(formatState(state).canLink).toBe(false);
      expect(openLinkPanel(state)).toBe(false);
    }
  });

  it.each([
    ['[th‸is](https://e.example "Tip")', "this", "https://e.example"],
    ["see <https://e.‸example> now", "https://e.example", "https://e.example"],
    ["see https://e.‸example/x now", "https://e.example/x", "https://e.example/x"],
  ])("stay as they are written when nothing was changed: %s", (text, words, href) => {
    const { state } = open(text);
    expect(linkAt(state)?.href).toBe(href);
    let sent = 0;
    openLinkPanel(state, (tr) => {
      const opened = state.apply(tr);
      setLink(words, href)(opened, (then) => {
        sent += 1;
        expect(then.docChanged).toBe(false);
        expect(linkTarget(opened.apply(then))).toBeNull();
      });
    });
    expect(sent).toBe(1);
  });

  it("keep their title when only the words or only the address changes", () => {
    const text = '[th‸is](https://e.example "Tip")';
    expect(run(text, openLinkPanel, setLink("that", "https://e.example"))).toBe(
      '[that](https://e.example "Tip")',
    );
    expect(run(text, openLinkPanel, setLink("this", "https://f.example"))).toBe(
      '[this](https://f.example "Tip")',
    );
  });
});

describe("paste", () => {
  const into = { plain: false, cell: false, among: false };
  const paste = (text: string, how = into) => {
    const { state, source } = open("‸start");
    const next = state.apply(state.tr.replaceSelection(pastedSlice(text, how)));
    return serializeMarkdown(next.doc, source);
  };

  beforeEach(() => rememberCopy(Slice.empty));

  it("reads Markdown, and keeps the space at either end of a few words", () => {
    expect(paste("**bold** ")).toBe("**bold** start");
    expect(paste("# Title\n\n- one\n- two")).toBe("# Title\n\n- one\n- two\n\nstart");
  });

  it("leaves a marker in the middle of a sentence as the words it is", () => {
    expect(paste("- not a list ", { ...into, among: true })).toBe("\\- not a list start");
  });

  it("brings text in as it is when it was asked for that way", () => {
    const out = paste("**not bold**\nnext ", { ...into, plain: true });
    expect(openRich(out)!.doc.children.map((n) => n.textContent)).toEqual([
      "**not bold**",
      "next start",
    ]);
  });

  it("never makes anything of HTML but the words it says", () => {
    expect(paste('<img src=x onerror="alert(1)"> ')).toContain('<img src=x onerror="alert(1)">');
  });

  it("goes into one cell of a table as one line", () => {
    const slice = pastedSlice("one\ntwo\n\nthree", { ...into, cell: true });
    expect(slice.content.textBetween(0, slice.content.size)).toBe("one two three");
    expect(slice.openStart).toBe(0);
  });

  it("puts back what was copied here exactly, and tells other apps in Markdown", () => {
    const { state } = open("- [x] do‸ne\n- [ ] to‸ do\n\nafter");
    const slice = state.selection.content();
    rememberCopy(slice);
    expect(pastedSlice(copiedText(slice), into)).toBe(slice);
    const whole = open("| A |\n|---|\n| 1 |").state.doc;
    expect(copiedText(new Slice(whole.content, 0, 0))).toBe("| A   |\n| --- |\n| 1   |");
    const words = open("some **bo‸ld** words‸").state.selection.content();
    expect(copiedText(words)).toBe("ld words");
  });
});

describe("pictures", () => {
  const A = `${"a".repeat(32)}.png`;
  const B = `${"b".repeat(32)}.jpg`;
  const md = (alt: string, name = A) => `![${alt}](pictures/${name})`;
  /** Select the picture, as a click on it does. */
  const pickIt: Command = (state, dispatch) => {
    let at = -1;
    state.doc.descendants((n, pos) => void (isPicture(n) && at < 0 && (at = pos)));
    dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, at)));
    return at >= 0;
  };

  it("go where the cursor is, and in the place of what is selected", () => {
    expect(run("one ‸two", insertPictures([A, B]))).toBe(`one ${md("")}${md("", B)}two`);
    expect(run("one ‸two‸ three", insertPictures([A]), type("x"))).toBe(`one ${md("")}x three`);
    expect(run("- a‸\n- b", insertPictures([A]))).toBe(`- a${md("")}\n- b`);
    expect(run("| A |\n|---|\n| 1‸ |", insertPictures([A]))).toContain(`| 1${md("")} |`);
  });

  it("go under code, and never into it", () => {
    expect(run("```\nco‸de\n```", insertPictures([A]))).toBe(`\`\`\`\ncode\n\`\`\`\n\n${md("")}`);
  });

  it("are drawn and described as they are told, and typing it all goes back in one Undo", () => {
    const [width, alt] = [changePicture({ width: 200 }), changePicture({ alt: "a" })];
    const more = changePicture({ alt: "a spade" }, true);
    expect(run(md(""), pickIt, width, alt, more)).toBe(`![a spade|200](pictures/${A})`);
    expect(run(md("was"), pickIt, alt, more, COMMANDS.undo)).toBe(md("was"));
    const { state } = open(md("was"));
    expect(pictureSelected(state)).toBeNull();
    expect(changePicture({ alt: "x" })(state)).toBe(false);
  });

  it("stay in a link whose words are changed", () => {
    const linked = run(
      `‸a ${md("spade")} b‸`,
      openLinkPanel,
      setLink("the spade", "https://x.org"),
    );
    expect(linked).toBe(`[the ${md("spade")}](https://x.org)`);
  });

  it("are their words to another app, and themselves to PM", () => {
    const { doc } = openRich(`a ${md("spade")} b`)!;
    const slice = doc.slice(1, doc.content.size - 1, true);
    expect(copiedText(slice)).toBe("a spade b");
    rememberCopy(slice);
    const into = { plain: false, cell: true, among: false };
    let found = 0;
    pastedSlice("a spade b", into).content.descendants((n) => void (isPicture(n) && found++));
    expect(found).toBe(1);
    // A person's notes hold none.
    pastedSlice("a spade b", { ...into, cell: false, lines: true }).content.descendants(
      (n) => void expect(isPicture(n)).toBe(false),
    );
  });

  it("are words in a file of another app's", () => {
    const { doc } = openRich(`a ${md("spade")} b\n\n| ${md("fork")} |\n|---|`)!;
    const word = editorState(doc, { markdown: false });
    const there = fitting(word, new Slice(doc.content, 0, 0)).content;
    expect(there.textBetween(0, there.size, " ")).toBe("a spade b fork");
    there.descendants((n) => expect(isPicture(n)).toBe(false));
  });
});
