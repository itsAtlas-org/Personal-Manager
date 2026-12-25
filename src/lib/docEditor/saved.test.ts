// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page shows is what is saved (#1135), on the ordinary edits a review found that broke it. Each
// is a document, what was done to it (`‸` is the cursor, two of them a selection) and the text that has
// to come out: with every line nobody touched as it was, and read back as the page stood.

import { type Node as PMNode, Slice } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import { Transform } from "prosemirror-transform";
import { beforeEach, describe, expect, it } from "vitest";

import { writeChecked } from "./check";
import { rememberCopy } from "./clipboard";
import { COMMANDS, editorState, linkTarget, openLinkPanel, setLink } from "./editing";
import { Page } from "./fuzz";
import { asRead } from "./inline";
import { agree, pageSees, type RawText, readerSees } from "./judge";
import { toggleTick } from "./lists";
import { openRich } from "./open";
import { docSchema as S } from "./schema";
import { serializeMarkdown } from "./serialize";
import { shape } from "./shape";

/** Open `marked`, do `edit`, and give the text back as it is first written: the check that would put a
 *  wrong one right (check.ts) has nothing to do here. */
function after(marked: string, edit: (page: Page) => void): string {
  const at: number[] = [];
  openRich(marked)!.doc.descendants((n, pos) => {
    for (let i = 0; i < (n.text?.length ?? 0); i++) {
      if (n.text![i] === "‸") at.push(pos + i - at.length);
    }
  });
  const { doc, source } = openRich(marked.split("‸").join(""))!;
  const page = new Page(editorState(doc));
  const selection = TextSelection.create(doc, at[0] ?? 1, at[1] ?? at[0] ?? 1);
  page.dispatch(page.state.tr.setSelection(selection));
  edit(page);
  const now = page.state.doc;
  now.check();
  const text = serializeMarkdown(now, source);
  expect(writeChecked(now, source)).toEqual({ text, misread: null });
  // (`toEqual` for what it says when they aren't.)
  const same = (read: unknown, shown: unknown) => agree(shown, read) || expect(read).toEqual(shown);
  // (A line break in Markdown shown as text is only where its next line starts.)
  const read = (n: PMNode): PMNode => {
    if (n.isTextblock || !n.childCount) return n.isTextblock ? asRead(n, source.definitions) : n;
    return n.type.create(n.attrs, n.children.map(read));
  };
  same(shape(openRich(text)!.doc), shape(read(now)));
  // And by PM's reader, which knows nothing of any of this.
  const rawText: RawText = (raw, before) => ({
    above: before && !before.length ? "" : "\n",
    text: raw.textContent,
  });
  same(readerSees(text, []), pageSees(now, [...source.definitions.values()], rawText));
  return text;
}

const type = (words: string) => (page: Page) => page.type(words);
const key =
  (...names: string[]) =>
  (page: Page) =>
    names.forEach((n) => page.key(n));
const press = (name: keyof typeof COMMANDS) => (page: Page) => page.run(COMMANDS[name]);
const tick = (page: Page) => page.run(toggleTick);

beforeEach(() => rememberCopy(Slice.empty));

describe("a checkbox in front of bold, a link or code", () => {
  it.each([
    ["- [ ] **Bo‸ld** text\n- [ ] two", "- [x] **Bold** text\n- [ ] two"],
    ["- [ ] [li‸nk](https://e.org) text", "- [x] [link](https://e.org) text"],
    ["1. [ ] `x`‸", "1. [x] `x`"],
  ])("ticks %j and nothing else", (text, saved) => {
    expect(after(text, tick)).toBe(saved);
  });

  it("goes with the item, and away with it", () => {
    const two = "- [ ] one\n- [ ] ‸**Bold** text";
    expect(after(two, key("Tab"))).toBe("- [ ] one\n  - [ ] **Bold** text");
    expect(after("- [ ] ‸**Bold** text", key("Backspace"))).toBe("**Bold** text");
    expect(after("- [ ] ‸**Bold** text", press("bullet"))).toBe("- **Bold** text");
  });

  // PM's reader draws a checkbox in front of words. In front of anything else it shows `[ ]`.
  it.each([
    ["quote", "- [ ] ‸**Bold** text", "- > **Bold** text"],
    ["h2", "1. [x] ‸Title\n2. [ ] b", "1. ## Title\n2. [ ] b"],
    ["codeBlock", "- [ ] ‸a", "- ```\n  a\n  ```"],
  ] as const)("goes when %s is pressed in %j", (button, text, saved) => {
    expect(after(text, press(button))).toBe(saved);
  });

  it("stays while there are no words yet", () => {
    expect(after("- [x] a‸\n\n  b", key("Backspace"))).toBe("- [x]\n\n  b");
  });
});

// The page shows these three as they are written, so one that became plain words looks no different there.
describe("an image, a footnote mark and a reference", () => {
  const NOTE = "\n\n[^1]: The annual report.";
  const REFS = "\n\n[r]: https://d.io\n\n[e]: https://e.io";
  const back = key("Backspace");

  // A bare address runs on to the next space or `<`, and takes in what comes to stand against it.
  it.each([
    [`At https://e.org/q3 ‸[^1] now.${NOTE}`, back, `At <https://e.org/q3>[^1] now.${NOTE}`],
    [`At https://e.org/q3 ‸[a b][r] x${REFS}`, back, `At <https://e.org/q3>[a b][r] x${REFS}`],
    ["www.acme.com ‸![c](c.png)", back, "[www.acme.com](http://www.acme.com)![c](c.png)"],
    [
      `See this‸[^1].${NOTE}`,
      type(" at https://e.org/q3"),
      `See this at <https://e.org/q3>[^1].${NOTE}`,
    ],
    [`(*https://e.org/a_b*), ‸[^1]${NOTE}`, back, `(*<https://e.org/a_b>*),[^1]${NOTE}`],
    [
      `| A |\n|---|\n| www.a.com/x_y ‸[^1] |${NOTE}`,
      back,
      `| A |\n|---|\n| [www.a.com/x_y](http://www.a.com/x_y)[^1] |${NOTE}`,
    ],
    // These end by themselves.
    [`a@example.org ‸[^1]${NOTE}`, back, `a@example.org[^1]${NOTE}`],
    ["https://e.org/q3 ‸<b>x</b>", back, "https://e.org/q3<b>x</b>"],
  ])("aren't taken in by the address in %j", (text, edit, saved) => {
    expect(after(text, edit)).toBe(saved);
  });

  // `[name]` in front of another bracket is only words.
  it.each([
    [`See [r] ‸[^1].${NOTE}${REFS}`, `See [r][][^1].${NOTE}${REFS}`],
    [`See [r] ‸[e].${REFS}`, `See [r][][e].${REFS}`],
    [`See ![r] ‸[e].${REFS}`, `See ![r][][e].${REFS}`],
    [`See [r] ‸[x](https://x.io).${REFS}`, `See [r][][x](https://x.io).${REFS}`],
    [`See [r][] ‸[e].${REFS}`, `See [r][][e].${REFS}`],
    [`See [a][r] ‸[e].${REFS}`, `See [a][r][e].${REFS}`],
  ])("each stay one when the space between them goes in %j", (text, saved) => {
    expect(after(text, back)).toBe(saved);
  });

  it.each([
    [`See ‸[r]${REFS}`, "!", `See \\![r]${REFS}`],
    [`See [r]‸${REFS}`, "(x)", `See [r]\\(x)${REFS}`],
    [`See ‸[^1]${NOTE}`, "\\", `See \\\\[^1]${NOTE}`],
    [`[^1]‸ x${NOTE}`, ":", `[^1]\\: x${NOTE}`],
  ])("stay what they are with something typed against them: %j and %j", (text, words, saved) => {
    expect(after(text, type(words))).toBe(saved);
  });

  it("are left alone where nothing threatens them", () => {
    const text = `See [r], ![c](c.png) and [a b][e][^1]: https://e.org/q3, [^1].${NOTE}${REFS}`;
    expect(after(text.replace("See", "See‸"), type("n"))).toBe(text.replace("See", "Seen"));
  });

  it("written over two lines are drawn once they are on one", () => {
    const link = 'see [a](https://e.org\n"T") ‸x';
    expect(after(link, press("h1"))).toBe('# see [a](https://e.org "T") x');
    expect(after(link, type("y"))).toBe('see [a](https://e.org\n"T") yx');
    expect(after("see ![a\nb](c.png) ‸x", press("h1"))).toBe("# see ![a b](c.png) x");
  });

  it.each([
    [`See ![the c‸at](c.png) x`, "See ![the c\nat](c.png) x"],
    [`- See [two w‸ords][r] x${REFS}`, `- See [two w\n  ords][r] x${REFS}`],
    ['see [a](https://e.org‸\n"T") x', 'see [a](https://e.org\n"T") x'],
  ])("go on over the next line when it is broken in %j", (text, saved) => {
    expect(after(text, key("Shift-Enter"))).toBe(saved);
  });

  it("that lost a part are the words they say", () => {
    expect(after(`See [^1]‸ x${NOTE}`, back)).toBe(`See [^1 x${NOTE}`);
    expect(after("See ![a](b)‸ x", back)).toBe("See ![a](b x");
  });

  it("copied to stand beside themselves are two", () => {
    const out = after(`See ‸[^1]‸ x${NOTE}`, (page) => {
      page.copy();
      const { tr, doc, selection } = page.state;
      page.dispatch(tr.setSelection(TextSelection.create(doc, selection.to)));
      const [mark] = page.state.doc.firstChild!.children.filter((k) => k.text === "[^1]");
      page.dispatch(page.state.tr.replaceSelectionWith(mark, false));
    });
    expect(out).toBe(`See [^1][^1] x${NOTE}`);
  });

  describe("in words made a link", () => {
    /** As the panel does it, with the words left as they are in it. */
    const link = (page: Page) => {
      page.run(openLinkPanel);
      page.run(setLink(linkTarget(page.state)!.text, "https://n.org"));
    };

    it.each([
      [
        `See ‸![logo](a.png) and [the *docs*][r] here‸ x${REFS}`,
        `See [![logo](a.png) and the *docs* here](https://n.org) x${REFS}`,
      ],
      [`the ‸[r] today‸${REFS}`, `the [r today](https://n.org)${REFS}`],
      [`the **[big re‸port][r]**${REFS}`, `the **[big report](https://n.org)**${REFS}`],
      [`the [bi‸g][r] and [e]‸ x${REFS}`, `the [big and e](https://n.org) x${REFS}`],
      [
        `the ‸![x][r] a [^1]‸ x${NOTE}${REFS}`,
        `the [![x][r] a [^1]](https://n.org) x${NOTE}${REFS}`,
      ],
      ['the ‸a [b](https://e.org\n"T")‸ x', "the [a b](https://n.org) x"],
    ])("%j: a reference gives way to its words, and the others stay", (text, saved) => {
      expect(after(text, link)).toBe(saved);
    });

    it("stay also when the words round them are changed there", () => {
      const change = (page: Page) => {
        page.run(openLinkPanel);
        const words = linkTarget(page.state)!.text.replace("one", "two");
        page.run(setLink(words, "https://n.org"));
      };
      expect(after(`a ‸![x][r] one [^1] and [e]‸ x${NOTE}${REFS}`, change)).toBe(
        `a [![x][r] two [^1] and e](https://n.org) x${NOTE}${REFS}`,
      );
    });

    it("goes beside a reference the cursor is only next to", () => {
      const insert = (page: Page) => page.run(setLink("new", "https://n.org"));
      expect(after(`the [r]‸ x${REFS}`, insert)).toBe(`the [r][][new](https://n.org) x${REFS}`);
    });
  });
});

describe("the settings at the top of a file", () => {
  it("are shown as they are written, and stay settings", () => {
    const text = "---\ntags:\n  - one\ndate: 2024\n---\n\nP";
    expect(openRich(text)!.doc.children.map((n) => n.type.name)).toEqual([
      "raw_block",
      "paragraph",
    ]);
    expect(after(text.replace("one", "one‸"), type("5"))).toBe(text.replace("one", "one5"));
    expect(after("---\ntitle: a‸\ntags: b\n---\n# T", key("Enter"))).toBe(
      "---\ntitle: a\n\ntags: b\n---\n# T",
    );
    expect(after("---\ntitle: a\n---\nP‸", type("x"))).toBe("---\ntitle: a\n---\nPx");
  });

  it.each(["---\n\na: b\n\n---", "---\nJust words\n\n---", "---\n- a\n---", "a\n\n---\nb: c\n---"])(
    "are not what %j opens with",
    (text) => {
      expect(openRich(text)!.doc.children.map((n) => n.type.name)).not.toContain("raw_block");
    },
  );
});

describe("definitions", () => {
  it("on lines of their own stay there when one is edited", () => {
    expect(after("[x]: u1\n[y]: u2‸\n[z]: u3", type("q"))).toBe("[x]: u1\n[y]: u2q\n[z]: u3");
    expect(after("[^a]: One‸\n[^b]: Two", type("q"))).toBe("[^a]: Oneq\n[^b]: Two");
  });

  it("have a blank line after one that is none any more, or it would take in the next", () => {
    const { doc, source } = openRich("[x]: u1\n[y]: u2")!;
    const page = new Page(editorState(doc));
    page.dispatch(page.state.tr.setSelection(TextSelection.create(doc, 3)));
    page.key("Delete");
    expect(writeChecked(page.state.doc, source)).toEqual({
      text: "[x: u1\n\n[y]: u2",
      misread: null,
    });
  });
});

describe("Markdown shown as text", () => {
  it("is set in by what its first line now is, not by that and what the one before it was", () => {
    const text = "One\n\n  <div>\n  <p>two\n  </div>\n\nThree";
    const { doc, source } = openRich(text)!;
    const saved = (from: number, to: number, words: string) => {
      const start = doc.child(0).nodeSize + 1;
      const now = words ? S.text(words) : [];
      return writeChecked(
        new Transform(doc).replaceWith(start + from, start + to, now).doc,
        source,
      );
    };
    // With both it is four spaces, and code.
    expect(saved(0, 6, "")).toEqual({ text: text.replace("  <div>\n", ""), misread: null });
    // One that only had a word changed stays where it was.
    expect(saved(1, 4, "p")).toEqual({ text: text.replace("<div>", "<p>"), misread: null });
  });

  it("keeps a last line of nothing but a hard space, which isn't an empty one", () => {
    expect(after("One\n\n<div>\n<b>x‸\n\u00a0", type("y"))).toBe("One\n\n<div>\n<b>xy\n\u00a0");
  });
});

describe("a list after code set in by four spaces", () => {
  // Markdown reads one that counts from 2, or opens with nothing, as words there.
  it.each(["2. next", "- ", "1. "])("is one when it is %j", (words) => {
    const out = after("Steps:\n\n    run it‸", (page) => {
      page.key("Mod-Enter");
      page.type(words);
    });
    expect(out).toBe(`Steps:\n\n\`\`\`\nrun it\n\`\`\`\n\n${words.trim()}`);
  });

  it("leaves the code as it is when it needn't change", () => {
    const out = after("    run it‸", (page) => {
      page.key("Mod-Enter");
      page.type("- next");
    });
    expect(out).toBe("    run it\n\n- next");
  });
});

describe("a line break", () => {
  it("is a space where only one line can stand", () => {
    expect(after("a  \n‸b", press("h1"))).toBe("# a b");
    const table = "| A |\n|---|\n| o‸ne |\n\ntwo  \nth‸ree";
    const out = after(table, (page) => page.dispatch(page.state.tr.deleteSelection()));
    expect(out).toContain("| oree |");
    expect(after("a  \n‸b\n===", type("x"))).toBe("a  \nxb\n===");
  });
});

describe("what is pasted", () => {
  it.each([true, false])("brings nothing along that can't be seen (as plain text: %s)", (plain) => {
    expect(after("‸", (page) => page.paste("\ufeffhello\0 world", plain))).toBe("hello world");
  });
});

describe("what comes after a list", () => {
  it("in a quote stays after it", () => {
    expect(after("> - [ ] a‸\n> - [ ] b\n>\n> After", tick)).toBe(
      "> - [x] a\n> - [ ] b\n>\n> After",
    );
    expect(after("> Steps:\n>\n> 1. a‸\n> 2. b\n>\n> Then rest.", type("x"))).toBe(
      "> Steps:\n>\n> 1. ax\n> 2. b\n>\n> Then rest.",
    );
    expect(after("> > - a‸\n> >\n> > After", type("x"))).toBe("> > - ax\n> >\n> > After");
  });

  it("isn't taken in by an empty item or quote that gets words", () => {
    const inLast = (page: Page) => {
      const spots: number[] = [];
      page.state.doc.descendants((n, pos) => {
        if (n.isTextblock && !n.content.size) spots.push(pos + 1);
      });
      page.dispatch(page.state.tr.setSelection(TextSelection.create(page.state.doc, spots[0])));
      page.type("two");
    };
    expect(after("- one\n- \nAfter", inLast)).toBe("- one\n- two\n\nAfter");
    expect(after(">\nAfter", inLast)).toBe("> two\n\nAfter");
    expect(after("- one\n- \n\n  second para", inLast)).toBe("- one\n- two\n\nsecond para");
  });

  it("isn't glued on by a fence that was never closed", () => {
    const text = "- one‸\n\n  ```\n  code\n- two\n- three";
    expect(after(text, type("x"))).toBe(text.replace("‸", "x"));
    expect(after("- one\n\n  ```\n  co‸de\n- two", type("x"))).toBe(
      "- one\n\n  ```\n  coxde\n  ```\n- two",
    );
  });

  it("isn't taken in when it is a list set in by a little", () => {
    expect(after("Int‸ro\n\n  - a\n  - b", press("bullet"))).toBe("* Intro\n\n- a\n- b");
    expect(after("Int‸ro\n\n  - a\n  - b", press("checkbox"))).toBe("* [ ] Intro\n\n- a\n- b");
    expect(after("Int‸ro\n\n   1. a", press("bullet"))).toBe("- Intro\n\n1. a");
  });

  it("stays two blocks of code when they come to meet", () => {
    const out = after("    a\n\n‸x‸\n\n    b", (page) => {
      const { $from } = page.state.selection;
      page.dispatch(page.state.tr.delete($from.before(), $from.after()));
    });
    expect(out).toBe("    a\n\n```\nb\n```");
  });
});

describe("a quote written without a space after its marks", () => {
  it("keeps the space its lines start with", () => {
    expect(after(">```\n>def f():‸\n>```", type("\n    return"))).toBe(
      ">```\n>def f():\n>     return\n>```",
    );
    expect(after(">- a\n>- b‸", key("Tab"))).toBe(">- a\n>   - b");
  });
});

describe("an item", () => {
  it("with more space after its bullet than it needs is written with one", () => {
    const out = after("- one‸\n-  ", (page) => {
      const end = page.state.doc.content.size - 3;
      page.dispatch(page.state.tr.setSelection(TextSelection.create(page.state.doc, end)));
      page.type("two");
      page.key("Enter");
      page.type("three");
      page.key("Tab");
    });
    expect(out).toBe("- one\n- two\n  - three");
  });

  it.each([
    ["- [ ] ‸1. Call Ramit", "1\\. Call Ramit"],
    ["- [ ] ‸# Title", "\\# Title"],
    ["- [ ] ‸> words", "\\> words"],
  ])("%j leaves its checkbox as the words it was", (text, saved) => {
    expect(after(text, key("Backspace"))).toBe(saved);
  });

  it("that is only a tag keeps it when its checkbox goes", () => {
    const { doc, source } = openRich("- [ ] <br>")!;
    const page = new Page(editorState(doc));
    page.dispatch(page.state.tr.setSelection(TextSelection.create(doc, 4)));
    page.run(COMMANDS.bullet);
    expect(writeChecked(page.state.doc, source)).toEqual({ text: "- <br>", misread: null });
  });
});

describe("words", () => {
  it("after a hard space or a wide one are escaped like any others", () => {
    const pasted = after("‸", (page) => page.paste("\u00a01. First <script> *thing*", true));
    expect(pasted).toBe("\u00a01. First \\<script> \\*thing*");
    const heading = after("‸", (page) => page.paste("\u00a0\u00a0# Not a heading", true));
    expect(heading).toBe("\u00a0\u00a0# Not a heading");
    expect(after("\u3000字‸", type(" [x] <b>"))).toBe("\u3000字 [x] \\<b>");
  });

  it("that were code are escaped once they aren't", () => {
    expect(after("```\n1.     a*b‸*c (see\n```", press("codeBlock"))).toBe("1\\.     a\\*b*c (see");
  });

  it("are escaped too after bold inside a word", () => {
    const out = after("a‸(b)‸c", (page) => {
      page.run(COMMANDS.bold);
      page.dispatch(page.state.tr.setSelection(TextSelection.atEnd(page.state.doc)));
      page.dispatch(page.state.tr.insertText(" then <b>raw</b> and *stars* and [x](y)"));
    });
    expect(out).toBe("&#97;**(b)**&#99; then \\<b>raw\\</b> and \\*stars* and \\[x](y)");
    expect(after("これは‸「重要」‸です", press("bold"))).toBe("これ&#12399;**「重要」**&#12391;す");
  });

  it("with two line breaks between them stay one paragraph", () => {
    expect(after("one‸  \ntwo", key("Shift-Enter"))).toBe("one\\\n\\\ntwo");
    const cut = after("one  \n‸mid‸  \ntwo", (page) =>
      page.dispatch(page.state.tr.deleteSelection()),
    );
    expect(cut).toBe("one  \n\\\ntwo");
  });

  it("bold over the end of a link and half of an italic word show no asterisks", () => {
    const out = after("see [the ‸link](https://e.org) *no‸w* ok", press("bold"));
    expect(openRich(out)!.doc.textContent).toBe("see the link now ok");
  });

  it("in code take no formatting a table can't write", () => {
    const TABLE = "| A | B |\n|---|---|\n| x‸ | y |";
    const out = after(TABLE, type(" `grep 'a\\|b'`"));
    expect(out).toBe("| A | B |\n|---|---|\n| x grep 'a\\\\\\|b' | y |");
    expect(openRich(out)!.doc.textContent).toBe("ABx grep 'a\\|b'y");
  });

  it("that are half of an image or a footnote mark take no formatting", () => {
    expect(after("see ![a ‸cat](c.png) now‸", press("bold"))).toBe("see ![a cat](c.png) **now**");
    // A whole one does, also beside another.
    expect(after("a <b>‸<i>‸ c", press("bold"))).toBe("a <b>**<i>** c");
  });

  it("struck from inside a link to the next line are, on both", () => {
    expect(after("**[a li‸nk](https://e.org)**\nand‸ on", press("strike"))).toBe(
      "**[a li~~nk~~](https://e.org)**\n~~and~~ on",
    );
  });

  it("linked up to the end of a line in a list are a link", () => {
    const link = (page: Page) => page.run(setLink("word ", "https://e.org"));
    expect(after("- a ‸word\n  ‸and on", link)).toBe("- a [word](https://e.org)\n  and on");
  });

  it("in code keep the spaces at both ends, whatever stands between them", () => {
    expect(after("a‸ \u3000 ‸b", press("code"))).toBe("a`  \u3000  `b");
  });

  it("in code that runs over a line end stay code in a list or a quote", () => {
    expect(after("> a‸ `b\n> c` d", type("x"))).toBe("> ax `b\n> c` d");
    expect(after("- a ‸`b\n  c` d", press("h1"))).toBe("- # a `b c` d");
    // One line of it starts another way, so it is shown as it is written. It is code all the same.
    expect(after("> a ‸`b\nc` d", press("h1"))).toBe("> # a `b c` d");
  });

  it("keep a `>` that starts a line and is none of a quote's", () => {
    // Set in by four spaces it goes on with the line above, and it isn't the item's either.
    const image = after("-    a‸ ![b\n    > c](d.png) e", type("x"));
    expect(image).toBe("-    ax ![b > c](d.png) e");
    expect(after("> a‸ ![b\n> c](d.png) e", type("x"))).toBe("> ax ![b\n> c](d.png) e");
  });

  it("typed against italics leave them italics", () => {
    expect(after("and‸ _two_", key("Delete"))).toBe("and*two*");
  });

  it("nobody touched never get a backslash, however much is typed beside them", () => {
    const old =
      "The meeting (held on 3 May) was long, and Ramit's notes - all of them - say: 5 * 3.";
    const tags = " <b>x</b>".repeat(40);
    expect(after(`${old}‸ ${old}`, type(tags))).toBe(`${old}${" \\<b>x\\</b>".repeat(40)} ${old}`);
    // Nor in a paragraph too long to look for the right ones in.
    const long = Array.from({ length: 1400 }, () => old).join(" ");
    const { doc, source } = openRich(long)!;
    const words = " <b> and *a* and [x](y) 1. (c), d's";
    const typed = new Transform(doc).insert(old.length + 1, S.text(words)).doc;
    const { text, misread } = writeChecked(typed, source);
    expect(misread).toBeNull();
    expect(text.length - long.length - words.length).toBeLessThan(6);
    expect(text.replace(/\\/g, "")).toBe(`${old}${words}${long.slice(old.length)}`);
  });

  it("get one where what is beside them has made them mean something", () => {
    expect(after("a * ‸b*c", key("Backspace"))).toBe("a \\*b*c");
  });

  it("can be formatted from any letter to any other", () => {
    const wrong: string[] = [];
    for (const text of [
      "see www.example.org",
      "これは「重要」です",
      "a (b) [c](https://e.org) *d* ef",
    ]) {
      const { doc, source } = openRich(text)!;
      const end = doc.content.size - 1;
      for (let from = 1; from < end; from++) {
        for (let to = from + 1; to <= end; to++) {
          for (const name of ["bold", "italic", "strike", "code"] as const) {
            const page = new Page(editorState(doc));
            page.dispatch(page.state.tr.setSelection(TextSelection.create(doc, from, to)));
            press(name)(page);
            const saved = serializeMarkdown(page.state.doc, source);
            if (
              JSON.stringify(shape(openRich(saved)!.doc)) !== JSON.stringify(shape(page.state.doc))
            )
              wrong.push(`${name} ${from}-${to}: ${saved}`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("what opens as a page", () => {
  it.each([
    "1.\n\n    text",
    "\u3000字 **b**\n\nmore",
    "- ```\n  a\n\n\nb",
    "> [^1]: note\n>\n> x",
  ])("%j does, and comes back as it was", (text) => {
    const { doc, source } = openRich(text)!;
    const kinds = doc.children.map((n) => n.type.name);
    expect(kinds).not.toContain("raw_block");
    expect(serializeMarkdown(doc.type.create(null, doc.content), source)).toBe(text);
  });
});

describe("a copy of words that reach over cells", () => {
  it("goes into a cell as words", () => {
    const TABLE = "| A | B |\n|---|---|\n| one | two‸ |\n| three | four‸ |";
    const out = after(TABLE, (page) => {
      page.copy();
      const { doc, tr, selection } = page.state;
      page.dispatch(tr.setSelection(TextSelection.create(doc, selection.to)));
      page.paste(page.copied, false);
    });
    expect(out.split("\n").slice(0, 3)).toEqual(
      TABLE.split("\n").slice(0, 2).concat("| one | two |"),
    );
    expect(openRich(out)!.doc.textContent).toMatch(/^ABonetwothreefour.*three four$/);
  });
});
