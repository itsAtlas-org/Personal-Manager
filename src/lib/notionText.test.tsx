// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Rust makes of a page of Notion (src-tauri/src/notion/), read by the page's own reader and editor: the
// two sides have to mean the same by it. The file is written and pinned by `markdown_tests.rs`.

import { render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import mixtures from "../../src-tauri/src/notion/fixtures/mixtures.json?raw";
import page from "../../src-tauri/src/notion/fixtures/page.md?raw";
import { openRich } from "./docEditor/open";
import { serializeMarkdown } from "./docEditor/serialize";
import { Markdown } from "./markdown";

const body = page.replace(/\r\n/g, "\n").trimEnd();

describe("a page out of Notion", () => {
  const { container } = render(<Markdown>{body}</Markdown>);
  const all = (what: string) =>
    [...container.querySelectorAll(what)].map((e) => e.textContent?.trim());

  it("has its headings, lists, boxes and table", () => {
    expect(all("h1,h2,h3,h4")).toEqual(["What to pack", "A heading that opens", "Things"]);
    expect(container.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
    expect(container.querySelectorAll("input[checked]")).toHaveLength(1);
    expect(container.querySelectorAll("ol > li")).toHaveLength(2);
    expect(container.querySelectorAll("ul > li > ul > li")).toHaveLength(1);
    expect(all("th")).toEqual(["What", "How many", "Name", "Kind", "Packed", "When"]);
    expect(all("tbody td").slice(0, 4)).toEqual(["Pegs", "12", "Tent", "Big, Old"]);
    expect(container.querySelectorAll("blockquote")).toHaveLength(2);
    expect(container.querySelectorAll("blockquote")[1].textContent?.trim()).toBe(
      "💡 Water is far away",
    );
  });

  it("keeps code to the letter", () => {
    expect(container.querySelector("code.language-javascript")?.textContent).toBe(
      "let a = `b` < 2;\n```\nend\n",
    );
  });

  it("links to other documents and to the web", () => {
    const links = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links.filter((l) => l?.startsWith("./doc-"))).toHaveLength(2);
    expect(links).toContain("https://example.com/site");
  });

  it("opens in the editor as a page and comes back as it was", () => {
    const opened = openRich(body);
    expect(opened).not.toBeNull();
    expect(serializeMarkdown(opened!.doc, opened!.source)).toBe(body);
  });
});

// Formatting in every mixture (`mixtures_of_formatting` in inline_tests.rs): a run is its text and its marks.
type Run = [text: string, marks: string];
type Char = [char: string, marks: string];

const TAGS: Record<string, string> = {
  bold: "strong",
  italic: "em",
  strike: "del",
  under: "u",
  code: "code",
  to: "a",
};

/** The letters with what each looks like. Space is left out: Markdown has its own ideas of it. */
const wanted = (runs: Run[]): Char[] =>
  runs.flatMap(([text, marks]) => {
    const said = marks
      .split(" ")
      .map((m) => TAGS[m.split(":")[0]])
      .filter(Boolean)
      .sort()
      .join(" ");
    return [...text].filter((c) => /\S/.test(c)).map((c): Char => [c, said]);
  });

function shown(md: string): Char[] {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(<Markdown>{md}</Markdown>);
  const out: Char[] = [];
  const walk = (node: Node, marks: string[]) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const said = [...new Set(marks)].sort().join(" ");
        for (const c of child.textContent ?? "") if (/\S/.test(c)) out.push([c, said]);
      } else {
        const tag = (child as Element).tagName.toLowerCase();
        walk(child, Object.values(TAGS).includes(tag) ? [...marks, tag] : marks);
      }
    }
  };
  walk(root, []);
  return out;
}

const without = (marks: string, gone: string) =>
  marks
    .split(" ")
    .filter((m) => m !== gone)
    .join(" ");

/** The same, but for two things that are meant: an italic that can't be told from the bold beside it goes, and a
 *  bare address is a link. */
const alike = (want: string, got: string) =>
  want === got ||
  without(want, "em") === got ||
  want === without(got, "a") ||
  without(want, "em") === without(got, "a");

describe("formatting in every mixture", () => {
  it("looks as it did in Notion", () => {
    const all = JSON.parse(mixtures) as [Run[], string][];
    const wrong = all.filter(([runs, md]) => {
      // A space with a link on it is written as its address: nothing else would be left of it.
      if (runs.some(([text, marks]) => text.trim() === "" && marks.includes("to:"))) return false;
      const [want, got] = [wanted(runs), shown(md)];
      return (
        want.length !== got.length ||
        !want.every(([c, marks], i) => c === got[i][0] && alike(marks, got[i][1]))
      );
    });
    expect(`${wrong.length} of ${all.length}`).toBe(`0 of ${all.length}`);
  }, 120_000);
});
