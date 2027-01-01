// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import page from "../../../src-tauri/src/notion/fixtures/page.md?raw";
import { plainWords, tablesIn, wholeLines, wordsIn } from "./documentTables";

describe("the words of a line", () => {
  it.each([
    ["**Bold**, *soft* and ~~gone~~", "Bold, soft and gone"],
    ["***both*** and **one *in* another**", "both and one in another"],
    ["[Oslo](./doc-1.md) and [a (b)](https://example.org/a_(b))", "Oslo and a (b)"],
    ["![a picture](./x.png) beside", "beside"],
    ["one<br>two<br/>three", "one two three"],
    ['<span style="color:#aa0000">red</span> <u>line</u>', "red line"],
    ["2 \\* 3 \\| 4 \\_x\\_", "2 * 3 | 4 _x_"],
    ["a &amp; b &#42;c&#42; &unknown;", "a & b *c* &unknown;"],
    ["`**as it is**`", "**as it is**"],
    ["snake_case_name and _soft_", "snake_case_name and soft"],
    ["2 * 3 * 4", "2 * 3 * 4"],
    ["1 < 2 and 3 > 2", "1 < 2 and 3 > 2"],
    ["<https://example.org>", "https://example.org"],
    ["पढ़ो **और** लिखो，*好*", "पढ़ो और लिखो，好"],
  ])("%s", (markdown, words) => expect(plainWords(markdown)).toBe(words));
});

describe("the tables of a document", () => {
  it("have the heading above them, and plain cells, as many as there are columns", () => {
    const [table, ...others] = tablesIn(
      [
        "# Words",
        "",
        "Some text with a | in it.",
        "",
        "## To *keep*",
        "",
        "| Quote | By |",
        "| :--- | ---: |",
        "| [Slow is smooth](./doc-1.md) | **A. Person** |",
        "| Either \\| or |",
        "|  |  |",
        "| One | Two | Three |",
        "",
        "After.",
      ].join("\n"),
    );
    expect(others).toEqual([]);
    expect(table).toEqual({
      title: "To keep",
      columns: ["Quote", "By"],
      rows: [
        ["Slow is smooth", "A. Person"],
        ["Either | or", ""],
        ["One", "Two"],
      ],
    });
  });

  it("are one where the same columns go on, and two where something stands between them", () => {
    const part = (n: number) => `| A | B |\n| --- | --- |\n| ${n} | x |\n`;
    expect(tablesIn(`${part(1)}\n${part(2)}`).map((t) => t.rows.length)).toEqual([2]);
    expect(tablesIn(`${part(1)}\nBetween\n\n${part(2)}`).map((t) => t.rows.length)).toEqual([1, 1]);
  });

  it("aren't looked for in code, and one without a row is none", () => {
    const table = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    expect(tablesIn(`\`\`\`\n${table}\n\`\`\``)).toEqual([]);
    expect(tablesIn("| A | B |\n| --- | --- |\n")).toEqual([]);
    expect(tablesIn("A line\n---\nno table")).toEqual([]);
  });

  it("are found in a long spreadsheet, where PM writes the name before each cell", () => {
    const text = [
      "## Sheet: Words",
      "",
      "### Overview",
      "",
      'Sheet "Words": 2 columns (Quote [string], By [string]); 50 rows.',
      "",
      "### Rows",
      "",
      "Quote: Note: be kind | By: A. Person",
      "Quote: This | or: that | By: ",
      "Quote: Last | By: B. Person",
    ].join("\n");
    expect(tablesIn(text)).toEqual([
      {
        title: "Words",
        columns: ["Quote", "By"],
        rows: [
          ["Note: be kind", "A. Person"],
          ["This | or: that", ""],
          ["Last", "B. Person"],
        ],
      },
    ]);
    expect(wordsIn(text)).toContain("Quote | By\nNote: be kind | A. Person");
  });

  it("are found in a short spreadsheet too, by the sheet's name", () => {
    const text = "## Sheet: Trips\n\n### Overview\n\nx\n\n### Rows\n\n| A |\n| --- |\n| 1 |\n";
    expect(tablesIn(text)).toEqual([{ title: "Trips", columns: ["A"], rows: [["1"]] }]);
  });

  it("come out of a page as the import from Notion writes it", () => {
    const tables = tablesIn(page);
    expect(tables.length).toBeGreaterThan(0);
    for (const cell of tables.flatMap((t) => [...t.columns, ...t.rows.flat()])) {
      expect(cell).not.toMatch(/\]\(|\*\*|<\/|&#/);
    }
  });
});

describe("the document's words", () => {
  const text =
    "# Trips\n\n> **Oslo**, 2019\\\n- [Rome](./doc-1.md)\n\n\n\n| A | B |\n| - | - |\n| x\\|y | 2 |";
  it("keep the headings and the rows", () => {
    expect(wordsIn(text)).toBe("# Trips\n\nOslo, 2019\n- Rome\n\nA | B\nx/y | 2");
  });
  it("go without the tables when asked", () => {
    expect(wordsIn(text, false)).toBe("# Trips\n\nOslo, 2019\n- Rome");
  });
  it("end with the last whole line where PM had to stop", () => {
    expect(wholeLines("one\ntw", true)).toBe("one");
    expect(wholeLines("one\ntw", false)).toBe("one\ntw");
  });
});
