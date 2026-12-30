// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Markdown } from "./markdown";
import { tagsFor, textTag } from "./markdownTags";

const draw = (source: string) =>
  renderToStaticMarkup(createElement(Markdown, null, source))
    .replace(/^<div class="pm-markdown">|<\/div>$/g, "")
    .replace(/^<p>([\s\S]*)<\/p>$/, "$1");

describe("text tags in Markdown", () => {
  it.each(["u", "sub", "sup"])("draws <%s>", (tag) => {
    expect(draw(`a <${tag}>b **c**</${tag}> d`)).toBe(`a <${tag}>b <strong>c</strong></${tag}> d`);
  });

  it("draws a highlight in its colour or the usual one, and words in theirs", () => {
    expect(draw("<mark>a</mark>")).toContain('<mark class="pm-highlight"');
    expect(draw('<mark style="background: #ABCDEF;">a</mark>')).toContain("--pm-behind:#abcdef");
    expect(draw('<span style="color:#c5221f">a</span>')).toContain('class="pm-text-colour"');
  });

  it("sets a paragraph or a heading to its side", () => {
    expect(draw('<div align="center">\n\n# T\n\n</div>')).toBe(
      '<div align="center"><h1>T</h1></div>',
    );
  });

  it("drops every other tag, and anything more in one of these", () => {
    for (const tag of [
      "<u onclick=x>",
      "<mark class='x'>",
      '<span style="color:red">',
      '<span style="color:#fff;position:fixed">',
      '<span style="background:#ffffff">',
      '<mark style="background:url(https://example.org)">',
      "<script>",
      "<b>",
    ]) {
      expect(draw(`x ${tag}a</u></mark></span></script></b>`), tag).toBe("x a");
    }
  });

  it("leaves tags that don't pair up, or have nothing between them, dropped", () => {
    expect(draw("x <u>a")).toBe("x a");
    expect(draw("x </u>a")).toBe("x a");
    expect(draw("x <u></u>a")).toBe("x a");
    expect(draw("x <u>a <sup>b</u> c</sup>")).toBe("x <u>a b</u> c");
  });

  it("takes a file made of nothing but tags", () => {
    const many = 3000;
    expect(draw("x" + "<u>".repeat(many) + "a" + "</u>".repeat(many)).length).toBeLessThan(500);
    expect(draw("x" + "<u><sup>".repeat(many) + "a" + "</u>".repeat(many)).length).toBeLessThan(
      500,
    );
  });

  it("writes what it reads", () => {
    for (const html of [
      "<u>",
      "<sub>",
      "<mark>",
      '<mark style="background-color:#aecbfa">',
      '<span style="color:#c5221f">',
    ]) {
      expect(tagsFor(textTag(html)!)[0]).toBe(html);
    }
  });
});
