// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// jsdom has no editing engine, so a typed box goes the way of a browser whose `insertText` failed, and an
// editor gets a small one. How the real engines take the words was tried in Chromium and in WebKit.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fieldOf, Writer } from "./field";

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
    for (const text of ["Buy", "Buy milk", "Buy milk and"]) expect(w.write([], text)).toBe(true);
    expect(w.write(["Buy milk and bread."], "")).toBe(true);
    expect(el.value).toBe("Buy milk and bread.");
    expect(heard).toBe(4);
    expect(el.selectionStart).toBe(el.value.length);
  });

  it("changes only the end that differs", () => {
    const el = area();
    const put: string[] = [];
    el.addEventListener("input", (e) => put.push((e as InputEvent).data ?? ""));
    const w = new Writer(el);
    w.write([], "I like to walk");
    w.write([], "I like two walks");
    expect(el.value).toBe("I like two walks");
    expect(put).toEqual(["I like to walk", "wo walks"]);
  });

  it("puts a space between passages, and between them and what stands there", () => {
    const el = area("Hello world", 6);
    const w = new Writer(el);
    w.write(["Big."], "And");
    w.write(["And blue."], "");
    w.end();
    expect(el.value).toBe("Hello Big. And blue. world");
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
    new Writer(el).write([], "x");
    expect(el.value).toBe(before + adds);
  });

  it("takes the place of what is selected", () => {
    const el = area("Hello old world", 6, 9);
    const w = new Writer(el);
    w.write([], "new");
    w.write(["new and better"], "");
    w.end();
    expect(el.value).toBe("Hello new and better world");
  });

  it("leaves out the full stop at the end of a line of its own, until more follows", () => {
    const el = line();
    const w = new Writer(el);
    w.write(["Meeting with Ann."], "");
    expect(el.value).toBe("Meeting with Ann");
    w.write([], "At noon.");
    expect(el.value).toBe("Meeting with Ann. At noon");
    w.write(["At noon?"], "");
    expect(el.value).toBe("Meeting with Ann. At noon?");
  });

  it("keeps a line a line", () => {
    const el = line();
    new Writer(el).write(["one\ntwo  three"], "");
    expect(el.value).toBe("one two three");
  });

  it("stops when the box has another idea of what it holds", () => {
    const el = area();
    const w = new Writer(el);
    expect(w.write([], "one")).toBe(true);
    el.value = "something else";
    expect(w.write([], "one two")).toBe(false);
    expect(el.value).toBe("something else");
  });

  it("stops when the box is full", () => {
    const el = line();
    // As an engine does: what doesn't fit isn't there.
    el.addEventListener("input", () => {
      if (el.value.length > 5) el.value = el.value.slice(0, 5);
    });
    const w = new Writer(el);
    expect(w.write([], "abcd")).toBe(true);
    expect(w.write([], "abcd efgh")).toBe(false);
    expect(el.value).toBe("abcd ");
  });

  it("never cuts a character that takes two", () => {
    const el = area();
    const w = new Writer(el);
    w.write([], "\u{1F600}");
    w.write([], "\u{1F603}");
    expect(el.value).toBe("\u{1F603}");
  });

  it("writes nothing for silence", () => {
    const el = area("a");
    const w = new Writer(el);
    expect(w.write([], "")).toBe(true);
    expect(w.write(["  "], "")).toBe(true);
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
    w.write([], "in");
    w.write(["In between."], "Then");
    w.write(["Then more."], "");
    w.end();
    expect(el.innerHTML.replace(/&nbsp;/g, " ")).toBe("<p>Before In between. Then more. after</p>");
  });

  it("begins in an empty one", () => {
    const el = editor("", (e) => e, 0);
    const w = new Writer(el);
    expect(w.write([], "one")).toBe(true);
    expect(w.write([], "one two")).toBe(true);
    expect(el.textContent).toBe("one two");
  });

  it("stops when the cursor is no longer behind the words", () => {
    const el = editor("<p>a</p><p>b</p>", (e) => e.firstChild!.firstChild!, 1);
    const w = new Writer(el);
    w.write([], "one");
    document.getSelection()!.collapse(el.lastChild!.firstChild, 1);
    expect(w.write([], "one two")).toBe(false);
    expect(el.innerHTML).toBe("<p>a one</p><p>b</p>");
  });
});
