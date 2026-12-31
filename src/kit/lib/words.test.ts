// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  appLanguage,
  say,
  sayAs,
  sayCount,
  sayCountWith,
  sayList,
  sayWith,
  setWords,
} from "./words";

afterEach(() => setWords("en", {}));

/** What a person would read, with each element as [tag: its words]. */
function read(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(read).join("");
  if (!isValidElement(node)) return node == null || typeof node === "boolean" ? "" : String(node);
  const { type, props } = node as ReactElement<{ children?: ReactNode }>;
  const inside = read(props.children);
  return typeof type === "string" ? `[${type}: ${inside}]` : inside;
}
const bold = (c: ReactNode) => createElement("b", null, c);

describe("PM's words", () => {
  it("says the English text as it stands", () => {
    expect(appLanguage()).toBe("en");
    expect(say("Copied {name}", { name: "a.txt" })).toBe("Copied a.txt");
    expect(say("A {brace} nobody fills")).toBe("A {brace} nobody fills");
    expect(say("Nothing{x}{y}", { x: null, y: false })).toBe("Nothing");
    expect(sayAs("a verb", "Open")).toBe("Open");
    expect(sayList(["a", "b", "c"])).toBe("a, b and c");
  });

  it("counts", () => {
    const files = (n: number) => sayCount(n, "{n} file", "{n} files");
    expect([0, 1, 2].map(files)).toEqual(["0 files", "1 file", "2 files"]);
    expect(sayCount(1000, "{n} file", "{n} files", { n: "1,000" })).toBe("1,000 files");
  });

  it("puts elements in a text", () => {
    expect(read(sayWith("Read <b>this</b> first, {name}", { b: bold, name: "Ada" }))).toBe(
      "Read [b: this] first, Ada",
    );
    expect(read(sayWith("One <b>in {name}</b><x/>.", { b: bold, name: "it", x: "!" }))).toBe(
      "One [b: in it]!.",
    );
    expect(read(sayCountWith(1, "<b>{n}</b> file", "<b>{n}</b> files", { b: bold }))).toBe(
      "[b: 1] file",
    );
  });

  it("finds the other language, and stays English where it has nothing", () => {
    setWords("de", {
      "Copied {name}": "{name} kopiert",
      "{n} file|{n} files": "{n} Datei|{n} Dateien",
      "a verb::Open": "Öffnen",
      "Read <b>this</b>": "<b>Das</b> lesen",
    });
    expect(say("Copied {name}", { name: "a.txt" })).toBe("a.txt kopiert");
    expect(sayCount(1, "{n} file", "{n} files")).toBe("1 Datei");
    expect(sayCount(0, "{n} file", "{n} files")).toBe("0 Dateien");
    expect(sayAs("a verb", "Open")).toBe("Öffnen");
    expect(read(sayWith("Read <b>this</b>", { b: bold }))).toBe("[b: Das] lesen");
    expect(say("Not there yet")).toBe("Not there yet");
    expect(say("toString")).toBe("toString");
    expect(sayList(["a", "b", "c"])).toBe("a, b und c");
  });

  it("has each language's own plurals", () => {
    setWords("zh-Hans", { "{n} file|{n} files": "{n} 个文件" });
    expect([1, 5].map((n) => sayCount(n, "{n} file", "{n} files"))).toEqual([
      "1 个文件",
      "5 个文件",
    ]);
    setWords("hi", { "{n} file|{n} files": "{n} फ़ाइल|{n} फ़ाइलें" });
    expect([0, 1, 2].map((n) => sayCount(n, "{n} file", "{n} files"))).toEqual([
      "0 फ़ाइल",
      "1 फ़ाइल",
      "2 फ़ाइलें",
    ]);
  });

  it("puts Chinese's space between its own characters and a Latin name or a number", () => {
    setWords("zh-Hans", { "Edit {name}": "编辑{name}的资料", "In {name}": "在{name}中" });
    expect(say("Edit {name}", { name: "Mara" })).toBe("编辑 Mara 的资料");
    expect(say("Edit {name}", { name: "小明" })).toBe("编辑小明的资料");
    expect(sayList(["Mail", "Kalender", "Drive"])).toBe("Mail、Kalender 和 Drive");
    expect(sayList(["邮件", "文件"])).toBe("邮件和文件");
    expect(read(sayWith("In {name}", { name: "Garden" }))).toBe("在 Garden 中");
    setWords("de", { "Edit {name}": "{name}bearbeiten" });
    expect(say("Edit {name}", { name: "Mara" })).toBe("Marabearbeiten");
  });
});
