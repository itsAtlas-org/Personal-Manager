// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// jsdom has no editing engine, so a typed box goes the way of a browser whose `insertText` failed, and an
// editor gets a small one. How the real engines take the words was tried in Chromium and in WebKit.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fieldOf, joined, Writer } from "./field";

function put<T extends HTMLElement>(html: string): T {
  document.body.innerHTML = html;
  return document.body.querySelector("[data-it]") as T;
}

const typed = (html: string, value: string, from: number, to = from) => {
  const el = put<HTMLInputElement | HTMLTextAreaElement>(html);
  el.value = value;
  el.focus();
  el.setSelectionRange(from, to);
  return el;
};
const line = (value = "", from = value.length, to = from) =>
  typed('<input data-it type="text">', value, from, to);
const area = (value = "", from = value.length, to = from) =>
  typed("<textarea data-it></textarea>", value, from, to);

afterEach(() => {
  document.body.innerHTML = "";
});

describe("fieldOf: the boxes words can go into", () => {
  it.each([
    ["a line", '<input data-it type="text">'],
    ["a line that says nothing of its type", "<input data-it>"],
    ["a search", '<input data-it type="search">'],
    ["a textarea", "<textarea data-it></textarea>"],
    ["an editor", '<div data-it contenteditable="true"></div>'],
  ])("%s", (_, html) => {
    const el = put(html);
    expect(fieldOf(el)).toBe(el);
  });

  it("an editor, from a part of it", () => {
    const part = put('<div contenteditable="true"><p data-it>a</p></div>');
    expect(fieldOf(part)).toBe(part.parentElement);
  });

  it.each([
    ["a password", '<input data-it type="password">'],
    ["a date", '<input data-it type="date">'],
    ["an address of a site", '<input data-it type="url">'],
    ["a number typed as text", '<input data-it type="text" inputmode="numeric">'],
    ["one that is read only", '<input data-it readonly type="text">'],
    ["one that is off", "<textarea data-it disabled></textarea>"],
    ["an editor that is read only", '<div data-it contenteditable="false"></div>'],
    ["one that says no", '<input data-it data-dictation="off">'],
    ["one inside something that says no", '<p data-dictation="off"><input data-it></p>'],
    ["a button", "<button data-it>a</button>"],
  ])("not %s", (_, html) => {
    expect(fieldOf(put(html))).toBeNull();
  });
});

describe("Writer: words into a box", () => {
  it("writes them as they come, and tells the box's code of each", () => {
    const el = area();
    let heard = 0;
    el.addEventListener("input", () => heard++);
    const w = new Writer(el);
    for (const text of ["Buy", "Buy milk", "Buy milk and"]) expect(w.take([], text)).toBe(true);
    expect(w.take(["Buy milk and bread."], "")).toBe(true);
    expect(el.value).toBe("Buy milk and bread.");
    expect(heard).toBe(4);
    expect(el.selectionStart).toBe(el.value.length);
  });

  it("changes only the end that differs", () => {
    const el = area();
    const put: string[] = [];
    el.addEventListener("input", (e) => put.push((e as InputEvent).data ?? ""));
    const w = new Writer(el);
    w.take([], "I like to walk");
    w.take([], "I like two walks");
    expect(el.value).toBe("I like two walks");
    expect(put).toEqual(["I like to walk", "wo walks"]);
  });

  it("puts a space between passages, and between them and what stands there", () => {
    const el = area("Hello world", 6);
    const w = new Writer(el);
    w.take(["Big."], "And");
    w.take(["And blue."], "");
    w.end();
    expect(el.value).toBe("Hello Big. And blue. world");
  });

  it("puts none into Chinese", () => {
    const el = area("今天");
    const w = new Writer(el);
    w.take(["我们开会。"], "是");
    w.take(["是 Monday，"], "OK");
    w.take(["OK 吗"], "好 x");
    w.take(["好 x"], "y");
    expect(el.value).toBe("今天我们开会。是 Monday，OK 吗好 x y");
    const title = line();
    const t = new Writer(title);
    t.take(["开会。"], "");
    expect(title.value).toBe("开会");
    t.take(["明天。"], "");
    expect(title.value).toBe("开会。明天");
    expect(joined(["开会。", "明天", "见", "Ann"])).toBe("开会。明天见 Ann");
  });

  it("puts a clean Chinese text where it was said", () => {
    const el = area("今天");
    const w = new Writer(el);
    w.take(["呃开会"], "");
    expect(w.tidy("开会。")).toBe(true);
    expect(el.value).toBe("今天开会。");
  });

  it.each([
    ["Hello", " x"],
    ["Hello ", "x"],
    ["(", "x"],
    ["“", "x"],
    ["Line\n", "x"],
    ["", "x"],
  ])("after %j", (before, adds) => {
    const el = area(before);
    new Writer(el).take([], "x");
    expect(el.value).toBe(before + adds);
  });

  it("takes the place of what is selected", () => {
    const el = area("Hello old world", 6, 9);
    const w = new Writer(el);
    w.take([], "new");
    w.take(["new and better"], "");
    w.end();
    expect(el.value).toBe("Hello new and better world");
  });

  it("leaves out the full stop at the end of a line of its own, until more follows", () => {
    const el = line();
    const w = new Writer(el);
    w.take(["Meeting with Ann."], "");
    expect(el.value).toBe("Meeting with Ann");
    w.take([], "At noon.");
    expect(el.value).toBe("Meeting with Ann. At noon");
    w.take(["At noon?"], "");
    expect(el.value).toBe("Meeting with Ann. At noon?");
  });

  it("keeps a line a line", () => {
    const el = line();
    new Writer(el).take(["one\ntwo  three"], "");
    expect(el.value).toBe("one two three");
  });

  it("stops when the box has another idea of what it holds", () => {
    const el = area();
    const w = new Writer(el);
    expect(w.take([], "one")).toBe(true);
    el.value = "something else";
    expect(w.take([], "one two")).toBe(false);
    expect(el.value).toBe("something else");
  });

  it("stops when the box is full", () => {
    const el = line();
    // As an engine does: what doesn't fit isn't there.
    el.addEventListener("input", () => {
      if (el.value.length > 5) el.value = el.value.slice(0, 5);
    });
    const w = new Writer(el);
    expect(w.take([], "abcd")).toBe(true);
    expect(w.take([], "abcd efgh")).toBe(false);
    expect(el.value).toBe("abcd ");
  });

  it("never cuts a character that takes two", () => {
    const el = area();
    const w = new Writer(el);
    w.take([], "\u{1F600}");
    w.take([], "\u{1F603}");
    expect(el.value).toBe("\u{1F603}");
  });

  it("puts a clean text in the place of what was said, and what was said back", () => {
    const el = area("Hello world", 6);
    const w = new Writer(el);
    w.take(["Um send it."], "to");
    w.take(["To to Ann."], "");
    expect(el.value).toBe("Hello Um send it. To to Ann.world");
    expect(w.tidy("Send it to Ann.")).toBe(true);
    w.end();
    expect(el.value).toBe("Hello Send it to Ann. world");
    // Wherever the user is in the box by now.
    el.setRangeText("Oh, ", el.value.length, el.value.length, "end");
    expect(w.asSpoken).toBe("Um send it. To to Ann.");
    expect(w.untidy()).toBe(true);
    expect(el.value).toBe("Hello Um send it. To to Ann. worldOh, ");
    expect(w.untidy()).toBe(false);
  });

  it("puts neither where the other no longer stands", () => {
    const el = area();
    const w = new Writer(el);
    expect(w.tidy("Nothing was said.")).toBe(false);
    w.take(["um one two"], "");
    el.value = "um one";
    expect(w.tidy("One two.")).toBe(false);
    expect(el.value).toBe("um one");
    el.value = "um one two";
    expect(w.tidy("One two.")).toBe(true);
    el.value = "One, two.";
    expect(w.untidy()).toBe(false);
    expect(el.value).toBe("One, two.");
    expect(w.asSpoken).toBe("um one two");
  });

  it("leaves the user where they are in the box when it puts back what was said", () => {
    const el = area();
    const w = new Writer(el);
    w.take(["um one two"], "");
    w.tidy("One two.");
    el.setRangeText(" and then", el.value.length, el.value.length, "end");
    el.setSelectionRange(el.value.length - 4, el.value.length);
    expect(w.untidy()).toBe(true);
    expect(el.value).toBe("um one two and then");
    expect(el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)).toBe("then");
  });

  it("leaves them in front of it too, where they have typed since", () => {
    const el = area("Notes ", 6);
    const w = new Writer(el);
    w.take(["um one two"], "");
    w.tidy("One two.");
    el.setRangeText("My ", 0, 0, "end");
    expect(w.untidy()).toBe(true);
    expect(el.value).toBe("My Notes um one two");
    expect([el.selectionStart, el.selectionEnd]).toEqual([3, 3]);
  });

  it("has nothing to put back when the text was clean already", () => {
    const el = area();
    const w = new Writer(el);
    w.take(["Call the bank."], "");
    expect(w.tidy("Call the bank.")).toBe(false);
    expect([w.isUndone, w.isLatest]).toEqual([false, false]);
  });

  it("puts no space into a word that the user has gone to since", () => {
    const el = area("Hello world", 6);
    const w = new Writer(el);
    w.take(["Big"], "");
    el.setSelectionRange(2, 2);
    w.end();
    expect(el.value).toBe("Hello Bigworld");
  });

  it("puts in nothing that the box would cut off", () => {
    const el = area();
    el.maxLength = 12;
    const w = new Writer(el);
    w.take(["um ann bob"], "");
    expect(w.tidy("Ann, Bob, Al.")).toBe(false);
    expect(el.value).toBe("um ann bob");
    expect(w.tidy("Ann, Bob.")).toBe(true);
    el.setRangeText(" Al", el.value.length, el.value.length, "end");
    expect(w.untidy()).toBe(false);
    expect(el.value).toBe("Ann, Bob. Al");
  });

  it("knows when the box's own undo has brought back what was said", () => {
    const el = area();
    const w = new Writer(el);
    w.take(["um one two"], "");
    expect(w.isUndone).toBe(false);
    w.tidy("One two.");
    expect(w.isUndone).toBe(false);
    el.value = "One three.";
    expect(w.isUndone).toBe(false);
    el.value = "um one two";
    expect(w.isUndone).toBe(true);
  });

  it("knows that too when the clean text is a piece of what was said", () => {
    const el = area();
    const w = new Writer(el);
    w.take(["Call the bank um"], "");
    w.tidy("Call the bank");
    expect(w.isUndone).toBe(false);
    expect(w.isLatest).toBe(true);
    el.value = "Call the bank um";
    expect(w.isUndone).toBe(true);
    expect(w.isLatest).toBe(false);
    // And the other way round.
    const other = new Writer(area());
    other.take(["Call the bank"], "");
    other.tidy("Call the bank.");
    expect(other.isUndone).toBe(false);
  });

  it("leaves out the full stop of a clean line too", () => {
    const el = line();
    const w = new Writer(el);
    w.take(["um meeting with Ann."], "");
    expect(w.tidy("Meeting with Ann.")).toBe(true);
    expect(el.value).toBe("Meeting with Ann");
  });

  it("writes nothing for silence", () => {
    const el = area("a");
    const w = new Writer(el);
    expect(w.take([], "")).toBe(true);
    expect(w.take(["  "], "")).toBe(true);
    w.end();
    expect(el.value).toBe("a");
  });
});

describe("Writer: words into an editor", () => {
  /** `insertText` and `delete`, as far as one run of letters goes. */
  const engine = (command: string, _ui: boolean, text = "") => {
    const range = document.getSelection()!.getRangeAt(0);
    range.deleteContents();
    let node = range.startContainer;
    let offset = range.startOffset;
    if (!(node instanceof Text)) {
      const made = document.createTextNode("");
      range.insertNode(made);
      [node, offset] = [made, 0];
    }
    if (command === "insertText") {
      (node as Text).insertData(offset, text.replace(/ $/, "\u00a0"));
      offset += text.length;
    }
    document.getSelection()!.collapse(node, offset);
    return true;
  };
  beforeEach(() => {
    document.execCommand = engine as typeof document.execCommand;
  });
  afterEach(() => {
    // jsdom has none.
    delete (document as Partial<Document>).execCommand;
  });

  const editor = (html: string, node: (el: HTMLElement) => Node, offset: number) => {
    const el = put(`<div data-it contenteditable="true">${html}</div>`);
    document.getSelection()!.collapse(node(el), offset);
    return el;
  };

  it("goes into the run of letters the cursor is in", () => {
    const el = editor("<p>Before after</p>", (e) => e.firstChild!.firstChild!, 7);
    const w = new Writer(el);
    w.take([], "in");
    w.take(["In between."], "Then");
    w.take(["Then more."], "");
    w.end();
    expect(el.innerHTML.replace(/&nbsp;/g, " ")).toBe("<p>Before In between. Then more. after</p>");
  });

  it("takes a clean text in its place, and gives back what was said", () => {
    const el = editor("<p>Before</p>", (e) => e.firstChild!.firstChild!, 6);
    const w = new Writer(el);
    w.take(["um in in between."], "");
    expect(w.tidy("In between.")).toBe(true);
    expect(el.innerHTML).toBe("<p>Before In between.</p>");
    expect(w.untidy()).toBe(true);
    expect(el.innerHTML).toBe("<p>Before um in in between.</p>");
  });

  it("gives it back after a word that stood there, and when the user has gone on", () => {
    const text = (el: HTMLElement) => el.innerHTML.replace(/&nbsp;/g, " ");
    const el = editor("<p>Call tomorrow</p><p>b</p>", (e) => e.firstChild!.firstChild!, 5);
    const w = new Writer(el);
    w.take(["um remind the the Ann"], "");
    w.tidy("remind Ann");
    // The space between the two is PM's own.
    w.end();
    expect(text(el)).toBe("<p>Call remind Ann tomorrow</p><p>b</p>");
    document.getSelection()!.collapse(el.firstChild!.firstChild, 24);
    expect(w.untidy()).toBe(true);
    expect(text(el)).toBe("<p>Call um remind the the Ann tomorrow</p><p>b</p>");
    expect(document.getSelection()!.anchorOffset).toBe(24 + 11);

    // From another line, where they stay.
    const other = editor("<p>one</p><p>one</p>", (e) => e.lastChild!.firstChild!, 3);
    const second = new Writer(other);
    second.take(["um two"], "");
    second.tidy("two");
    document.getSelection()!.collapse(other.firstChild!.firstChild, 3);
    expect(second.untidy()).toBe(true);
    expect(text(other)).toBe("<p>one</p><p>one um two</p>");
    const { anchorNode, anchorOffset } = document.getSelection()!;
    expect([anchorNode, anchorOffset]).toEqual([other.firstChild!.firstChild, 3]);
  });

  it("begins in an empty one", () => {
    const el = editor("", (e) => e, 0);
    const w = new Writer(el);
    expect(w.take([], "one")).toBe(true);
    expect(w.take([], "one two")).toBe(true);
    expect(el.textContent).toBe("one two");
  });

  it("stops when the cursor is no longer behind the words", () => {
    const el = editor("<p>a</p><p>b</p>", (e) => e.firstChild!.firstChild!, 1);
    const w = new Writer(el);
    w.take([], "one");
    document.getSelection()!.collapse(el.lastChild!.firstChild, 1);
    expect(w.take([], "one two")).toBe(false);
    expect(el.innerHTML).toBe("<p>a one</p><p>b</p>");
  });
});
