// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Markdown view's toolbar and keys (plainEditing.ts): what each writes, that a second press takes it
// back, and that the page reads it as what the button is called.

import { describe, expect, it } from "vitest";

import type { FormatKey } from "./editing";
import { openRich } from "./open";
import {
  type PlainEdit,
  plainColour,
  plainEnter,
  plainFormat,
  plainIndent,
  plainLinkTarget,
  plainState,
  plainTable,
  plainTick,
  removePlainLink,
  setPlainLink,
} from "./plainEditing";

/** `|` marks the cursor, or the two ends of a selection. */
function read(marked: string): { text: string; from: number; to: number } {
  const from = marked.indexOf("|");
  const rest = marked.slice(0, from) + marked.slice(from + 1);
  const to = rest.indexOf("|");
  return to < 0
    ? { text: rest, from, to: from }
    : { text: rest.slice(0, to) + rest.slice(to + 1), from, to };
}
function write(text: string, edit: PlainEdit | null): string {
  if (!edit) return "nothing";
  const out = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
  const [a, b] = edit.select;
  return a === b
    ? `${out.slice(0, a)}|${out.slice(a)}`
    : `${out.slice(0, a)}|${out.slice(a, b)}|${out.slice(b)}`;
}
const press = (key: FormatKey, marked: string): string => {
  const { text, from, to } = read(marked);
  return write(text, plainFormat(text, from, to, key));
};
const enter = (marked: string): string => {
  const { text, from } = read(marked);
  return write(text, plainEnter(text, from));
};
const indent = (marked: string, dir: 1 | -1): string => {
  const { text, from, to } = read(marked);
  return write(text, plainIndent(text, from, to, dir));
};
const pressed = (marked: string): string[] => {
  const { text, from, to } = read(marked);
  const { pressed: on } = plainState(text, from, to);
  return (Object.keys(on) as FormatKey[]).filter((k) => on[k] && said(k));
};
/** What nothing has been done to is plain text on the left, which isn't worth saying. */
const said = (key: string) => key !== "paragraph" && key !== "left";
/** The page's blocks, by type, with the marks in them. */
function page(text: string): string[] {
  const out: string[] = [];
  openRich(text)!.doc.descendants((n) => {
    if (n.isText) {
      const marks = n.marks.map((m) => m.type.name).filter((m) => m !== "src");
      out.push(marks.length ? `${n.text}:${marks.sort().join("+")}` : n.text!);
    } else if (n.type.name !== "list_item") out.push(n.type.name);
    return true;
  });
  return out;
}

describe("marks", () => {
  it.each([
    ["bold", "a |b| c", "a **|b|** c", "b:strong"],
    ["italic", "a |b| c", "a *|b|* c", "b:em"],
    ["strike", "a |b| c", "a ~~|b|~~ c", "b:strike"],
    ["code", "a |b| c", "a `|b|` c", "b:code"],
  ] as const)("%s goes round the words, and off again", (key, before, after, shown) => {
    expect(press(key, before)).toBe(after);
    expect(page(read(after).text)).toContain(shown);
    expect(pressed(after)).toEqual([key]);
    expect(press(key, after)).toBe(before);
  });

  it("leaves the spaces at either end outside, where a mark would be only a character", () => {
    expect(press("bold", "a| b |c")).toBe("a **|b|** c");
  });

  it("with nothing chosen writes the marks round the cursor, and a second press takes them back", () => {
    expect(press("bold", "a |")).toBe("a **|**");
    expect(press("bold", "a **|**")).toBe("a |");
    expect(press("code", "|")).toBe("`|`");
  });

  it("goes off the whole stretch from a cursor in it, and off only the words chosen", () => {
    expect(press("bold", "**one t|wo**")).toBe("one t|wo");
    expect(press("bold", "**one |two| three**")).toBe("**one** |two| **three**");
  });

  it("takes in what is bold already, instead of ending it", () => {
    expect(press("bold", "|a **b** c|")).toBe("**|a b c|**");
    expect(press("bold", "**a |b** c|")).toBe("**|a b c|**");
  });

  it("puts bold and italic on the same words, and takes either off", () => {
    expect(press("italic", "**|a|**")).toBe("***|a|***");
    expect(pressed("***|a|***")).toEqual(["bold", "italic"]);
    expect(press("italic", "***|a|***")).toBe("**|a|**");
    expect(press("bold", "***|a|***")).toBe("*|a|*");
  });

  it("marks each line of a longer selection by itself, after its own marks", () => {
    expect(press("bold", "|# One\n\n- two\n> three|")).toBe(
      "# **|One**\n\n- **two**\n> **three|**",
    );
    expect(press("bold", "# **|One**\n\n- **two**\n> **three|**")).toBe(
      "# |One\n\n- two\n> three|",
    );
  });

  it("doesn't take an underscore in a word, an escaped star or code for a mark", () => {
    expect(pressed("snake_|case_name")).toEqual([]);
    expect(pressed("\\*a| b*")).toEqual([]);
    expect(pressed("`*a| b*`")).toEqual(["code"]);
    expect(pressed("_a| b_")).toEqual(["italic"]);
    expect(pressed("2 * 3| * 4")).toEqual([]);
  });

  it("gives code with backticks in it longer ones", () => {
    expect(press("code", "|a`b|")).toBe("``|a`b|``");
    expect(press("code", "|`a|")).toBe("`` |`a| ``");
  });

  it("does nothing in a code block", () => {
    expect(press("bold", "```\n|a|\n```")).toBe("nothing");
    expect(plainState("```\na\n```", 4, 5).enabled).toMatchObject({
      bold: false,
      bullet: false,
      codeBlock: true,
      undo: true,
    });
  });
});

describe("lines", () => {
  it.each([
    ["h1", "wo|rds", "# wo|rds", "heading"],
    ["h2", "wo|rds", "## wo|rds", "heading"],
    ["h3", "wo|rds", "### wo|rds", "heading"],
    ["bullet", "wo|rds", "- wo|rds", "list"],
    ["number", "wo|rds", "1. wo|rds", "list"],
    ["checkbox", "wo|rds", "- [ ] wo|rds", "list"],
    ["quote", "wo|rds", "> wo|rds", "blockquote"],
  ] as const)("%s goes on the line, and off again", (key, before, after, shown) => {
    expect(press(key, before)).toBe(after);
    expect(page(read(after).text)).toContain(shown);
    expect(pressed(after)).toEqual([key]);
    expect(press(key, after)).toBe(before);
  });

  it("changes one kind into another", () => {
    expect(press("h2", "# a|")).toBe("## a|");
    expect(press("number", "|- a\n- b|")).toBe("|1. a\n2. b|");
    expect(press("checkbox", "|* a\n* [x] b|")).toBe("|* [ ] a\n* [x] b|");
    expect(press("bullet", "- [x] a|")).toBe("- a|");
  });

  it("numbers on from the item above", () => {
    expect(press("number", "3. a\nb|")).toBe("3. a\n4. b|");
  });

  it("starts on an empty line", () => {
    expect(press("checkbox", "|")).toBe("- [ ] |");
    expect(press("h1", "a\n\n|")).toBe("a\n\n# |");
  });

  it("keeps what comes off a list its own paragraph, and what follows a new one out of it", () => {
    const off = press("bullet", "|- a\n- b|\n- c");
    expect(off).toBe("|a\n\nb|\n- c");
    expect(press("bullet", "- a\n- b|\n- c")).toBe("- a\n\nb|\n- c");
    expect(press("bullet", "a|\nb")).toBe("- a|\n\nb");
    expect(press("quote", "> a\n> b|\nc")).toBe("> a\n\nb|\n\nc");
    expect(press("bullet", "> - a\n> - b|")).toBe("> - a\n>\n> b|");
  });

  it("quotes several paragraphs as one quote", () => {
    expect(press("quote", "|a\n\nb|")).toBe("|> a\n>\n> b|");
    expect(page("> a\n>\n> b").filter((b) => b === "blockquote")).toHaveLength(1);
    expect(press("quote", "|> a\n>\n> b|")).toBe("|a\n\nb|");
  });

  it("leaves out a line the selection only ends in front of", () => {
    expect(press("bullet", "|a\n|b")).toBe("|- a|\n\nb");
  });

  it("puts lines in a code block and out of it", () => {
    expect(press("codeBlock", "x\n|a\nb|\ny")).toBe("x\n```\n|a\nb|\n```\ny");
    expect(pressed("```\na|\n```")).toEqual(["codeBlock"]);
    expect(press("codeBlock", "x\n```js\n|a\nb|\n```\ny")).toBe("x\n|a\nb|\ny");
    expect(press("codeBlock", "|```\na\n```|")).toBe("|a|");
    expect(press("codeBlock", "|")).toBe("```\n|\n```");
    // Never closed: it goes on to the end.
    expect(press("codeBlock", "```\na|")).toBe("a|");
  });

  it("draws a line across under the paragraph, never under its words as a heading", () => {
    expect(press("rule", "a|\nb\n\nc")).toBe("a\nb\n\n---\n\n|\n\nc");
    expect(press("rule", "a|")).toBe("a\n\n---\n\n|");
    expect(page("a\nb\n\n---\n\n\n\nc")).toContain("horizontal_rule");
  });
});

describe("a table", () => {
  it("goes under the paragraph with the cursor in its first cell, and is one on the page", () => {
    const at = (text: string, from = text.length) => write(text, plainTable(text, from, 2, 3));
    const table = "|     |     |\n| --- | --- |\n|     |     |\n|     |     |";
    const drawn = table.replace("|     ", "| |    ");
    expect(at("a b\nc\n\nd", 1)).toBe(`a b\nc\n\n${drawn}\n\nd`);
    expect(at("")).toBe(drawn);
    expect(at("a\n\n")).toBe(`a\n\n${drawn}`);
    expect(at("a\n")).toBe(`a\n\n${drawn}`);
    // In another table it goes under that one, not through it.
    expect(at("| A |\n|---|\n| 1 |", 2)).toBe(`| A |\n|---|\n| 1 |\n\n${drawn}`);
    expect(page(table).filter((b) => b === "table_row")).toHaveLength(3);
  });
});

describe("links", () => {
  const link = (marked: string, words: string, href: string) => {
    const { text, from, to } = read(marked);
    return write(text, setPlainLink(plainLinkTarget(text, from, to), words, href));
  };

  it("makes one of the words chosen, and changes the one the cursor is in", () => {
    expect(link("a |b| c", "b", "https://example.org/")).toBe("a [b](https://example.org/)| c");
    expect(link('see [th|is](./n.md "Title").', "that", "https://example.org/")).toBe(
      'see [that](https://example.org/ "Title")|.',
    );
    expect(plainState("see [this](x).", 6, 6).link).toBe(true);
    expect(plainState("see ![this](x).", 7, 7).link).toBe(false);
  });

  it("without words, or with the address as them, writes the address alone", () => {
    expect(link("|", "", "https://example.org/")).toBe("<https://example.org/>|");
    expect(link("|", "", "mailto:a@example.org")).toBe("<a@example.org>|");
    expect(plainLinkTarget("<a@example.org>", 3, 3)).toMatchObject({
      text: "a@example.org",
      href: "mailto:a@example.org",
    });
  });

  it("keeps brackets in the words and the address from ending it", () => {
    const out = link("|", "a [b]", "https://example.org/a_(b)").replaceAll("|", "");
    expect(out).toBe("[a \\[b\\]](<https://example.org/a_(b)>)");
    const [, ...words] = page(out);
    expect(words.map((w) => w.replace(/:link$/, "")).join("")).toBe("a [b]");
  });

  it("takes one off and leaves its words", () => {
    const { text, from, to } = read("see [**th|is**](x).");
    expect(write(text, removePlainLink(plainLinkTarget(text, from, to)))).toBe("see |**this**|.");
  });
});

describe("keys", () => {
  it("Enter goes on with a list or a quote, and ends it on an empty one", () => {
    expect(enter("- a|")).toBe("- a\n- |");
    expect(enter("- a| b")).toBe("- a\n- | b");
    expect(enter("  9. a|")).toBe("  9. a\n  10. |");
    expect(enter("- [x] a|")).toBe("- [x] a\n- [ ] |");
    expect(enter("> a|")).toBe("> a\n> |");
    expect(enter("- a\n- |")).toBe("- a\n|");
    expect(enter("> - |")).toBe("> |");
    expect(enter("> |")).toBe("|");
    expect(enter("words|")).toBe("nothing");
    expect(enter("|- a")).toBe("nothing");
    expect(enter("- - -|")).toBe("nothing");
    expect(enter("```\n- a|\n```")).toBe("nothing");
  });

  it("Tab puts an item in the one above with what is under it, and Shift+Tab takes it out", () => {
    expect(indent("- a\n- b|\n  - c\n- d", 1)).toBe("- a\n  - b|\n    - c\n- d");
    expect(indent("- a\n  - b|\n    - c\n- d", -1)).toBe("- a\n- b|\n  - c\n- d");
    expect(indent("1. a\n2. b|", 1)).toBe("1. a\n   2. b|");
    // The first item has none to go in, and an item goes in only one step.
    expect(indent("- a|", 1)).toBe("nothing");
    expect(indent("- a\n  - b|", 1)).toBe("nothing");
    expect(indent("- a|", -1)).toBe("nothing");
    expect(indent("words|", 1)).toBe("nothing");
  });

  it("ticks a box and unticks it", () => {
    const tick = (marked: string) => {
      const { text, from } = read(marked);
      return write(text, plainTick(text, from));
    };
    expect(tick("a\n- [ ] b|")).toBe("a\n- [x] b|");
    expect(tick("> 1. [x] b|")).toBe("> 1. [ ] b|");
    expect(tick("- b|")).toBe("nothing");
  });
});

describe("tags", () => {
  it.each([
    ["underline", "u", "underline"],
    ["sub", "sub", "sub"],
    ["sup", "sup", "sup"],
  ] as const)("%s goes round the words, and off again", (key, tag, mark) => {
    const after = `a <${tag}>|b|</${tag}> c`;
    expect(press(key, "a |b| c")).toBe(after);
    expect(page(read(after).text)).toContain(`b:${mark}`);
    expect(pressed(after)).toEqual([key]);
    expect(press(key, after)).toBe("a |b| c");
    expect(press(key, "a | c")).toBe(`a <${tag}>|</${tag}> c`);
    expect(press(key, `a <${tag}>|</${tag}> c`)).toBe("a | c");
  });

  it("goes with bold, and either comes off alone", () => {
    expect(press("bold", "<u>|b|</u>")).toBe("<u>**|b|**</u>");
    expect(press("underline", "<u>**|b|**</u>")).toBe("**|b|**");
    expect(press("bold", "<u>**|b|**</u>")).toBe("<u>|b|</u>");
    expect(press("underline", "<u>one |two| three</u>")).toBe("<u>one</u> |two| <u>three</u>");
  });

  it("is above the line or under it", () => {
    expect(press("sup", "H<sub>|2|</sub>O")).toBe("H<sup>|2|</sup>O");
  });

  const colour = (marked: string, which: "colour" | "highlight", to: string | null) => {
    const { text, from, to: end } = read(marked);
    return write(text, plainColour(text, from, end, which, to));
  };
  const state = (marked: string) => {
    const { text, from, to } = read(marked);
    const { colour, highlight } = plainState(text, from, to);
    return [colour, highlight];
  };
  const RED = '<span style="color:#c5221f">';

  it("colours words, gives them another colour, and takes it off", () => {
    expect(colour("a |b| c", "colour", "#c5221f")).toBe(`a ${RED}|b|</span> c`);
    expect(state(`a ${RED}|b|</span> c`)).toEqual(["#c5221f", "none"]);
    expect(colour(`${RED}one |two|</span> x`, "colour", "#188038")).toBe(
      `${RED}one</span> <span style="color:#188038">|two|</span> x`,
    );
    expect(colour(`${RED}one |two|</span> x`, "colour", "none")).toBe(`${RED}one</span> |two| x`);
    expect(colour(`a ${RED}b|</span>`, "colour", "none")).toBe("a b|");
    expect(colour(`a ${RED}b|</span>`, "colour", "#188038")).toBe(
      'a <span style="color:#188038">b|</span>',
    );
  });

  it("highlights words over several lines, and over what is highlighted already", () => {
    expect(colour("|a\n- b|", "highlight", null)).toBe("<mark>|a</mark>\n- <mark>b|</mark>");
    expect(colour("|a <mark>b</mark> c|", "highlight", "#aecbfa")).toBe(
      '<mark style="background-color:#aecbfa">|a b c|</mark>',
    );
    expect(state("<mark>|b|</mark>")).toEqual(["none", null]);
  });

  it("takes everything off with Clear formatting", () => {
    expect(press("clear", `**a** |*b* <u>c</u> \`d\` ${RED}e|</span> [f](g)`)).toBe(
      "**a** |b c d e| [f](g)",
    );
    expect(press("clear", "a|b")).toBe("nothing");
    expect(press("clear", "# <u>a|b</u>")).toBe("# a|b");
  });
});

describe("levels and sides", () => {
  it("makes a line any level of heading, or plain", () => {
    expect(press("h5", "## a|")).toBe("##### a|");
    expect(pressed("##### a|")).toEqual(["h5"]);
    expect(press("paragraph", "##### a|")).toBe("a|");
  });

  it("sets a paragraph to a side, to another, and back", () => {
    const right = 'x\n\n<div align="right">\n\none|\ntwo\n\n</div>\n\ny';
    expect(press("right", "x\n\none|\ntwo\n\ny")).toBe(right);
    expect(pressed(right)).toEqual(["right"]);
    expect(openRich(read(right).text)!.doc.child(1).attrs.align).toBe("right");
    expect(press("center", right)).toBe(right.replace("right", "center"));
    expect(press("left", right)).toBe("x\n\none|\ntwo\n\ny");
  });

  it("sets each paragraph and heading chosen, and leaves lists, quotes and code", () => {
    const after = press("center", "# a|b\nc\n\n- item\n\n> q\n\n```\nx\n```\nd|");
    const { doc } = openRich(read(after).text)!;
    expect(doc.children.map((n) => [n.type.name, n.attrs.align ?? null])).toEqual([
      ["heading", "center"],
      ["paragraph", "center"],
      ["list", null],
      ["blockquote", null],
      ["code_block", null],
      ["paragraph", "center"],
    ]);
    expect(press("center", "- a|")).toBe("nothing");
  });

  it("sets a table's column", () => {
    const table = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const at = table.indexOf("2");
    const side = (text: string, key: FormatKey, at: number) => plainFormat(text, at, at, key);
    const edit = side(table, "right", at)!;
    const after = table.replace("| --- |\n", "| ---: |\n");
    expect(table.slice(0, edit.from) + edit.insert + table.slice(edit.to)).toBe(after);
    expect(edit.select).toEqual([at + 1, at + 1]);
    expect(plainState(after, at, at).pressed.right).toBe(true);
    expect(plainState(after, 2, 2).pressed.right).toBe(false);
    expect(side(table, "justify", at)).toBeNull();
  });

  it("moves an item in and out with the buttons", () => {
    expect(press("indent", "- a\n- b|")).toBe("- a\n  - b|");
    expect(press("outdent", "- a\n  - b|")).toBe("- a\n- b|");
  });
});
