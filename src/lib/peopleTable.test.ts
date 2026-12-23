// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Copy as table": which columns, what a cell holds, what a spreadsheet and a Pinboard note make of
// the two clipboard forms. Invented people only.

import { describe, expect, it } from "vitest";
import fixtures from "../../tests/people-table-fixtures.json";
import { cleanCell, clipboardTable, tableCells } from "./peopleTable";
import type { PeopleTableRow } from "./types";

function row(over: Partial<PeopleTableRow> = {}): PeopleTableRow {
  return {
    name: "Ada Example",
    phones: [],
    emails: [],
    companies: [],
    titles: [],
    addresses: [],
    birthday: null,
    labels: [],
    ...over,
  };
}

const FULL = row({
  phones: ["+44 20 7946 0000", "+1 555 0100"],
  emails: ["ada@example.org", "ada.work@example.org"],
  companies: ["Example & Sons"],
  titles: ["Engineer <chief>"],
  addresses: ["1 Example Street,\nExampleton\n\nAB1 2CD", "2 Sample Road\nSampleford"],
  birthday: "1990-04-05",
  labels: ["Friends", "Climbing"],
});

describe("the cells", () => {
  it("has every column, several values in one cell and an address on one line", () => {
    expect(tableCells([FULL])).toEqual([
      ["Name", "Phone", "Email", "Company", "Job title", "Address", "Birthday", "Labels"],
      [
        "Ada Example",
        "+44 20 7946 0000, +1 555 0100",
        "ada@example.org, ada.work@example.org",
        "Example & Sons",
        "Engineer <chief>",
        "1 Example Street, Exampleton, AB1 2CD; 2 Sample Road, Sampleford",
        "05-04-1990",
        "Friends, Climbing",
      ],
    ]);
  });

  it("leaves out a column nobody has anything in, and keeps the order of the people", () => {
    const rows = [row({ name: "Zed" }), row({ name: "Ada", birthday: "--04-15" })];
    expect(tableCells(rows)).toEqual([
      ["Name", "Birthday"],
      ["Zed", ""],
      ["Ada", "15 April"],
    ]);
  });

  it("makes one clean line of a value", () => {
    expect(cleanCell("  a\tb\r\nc\u2028d  ")).toBe("a b c d");
    // A right-to-left override, a zero-width space and a NUL go; an emoji's joiner stays.
    expect(cleanCell("a\u202Eb\u200Bc\u0000d")).toBe("abcd");
    expect(cleanCell("👩\u200D💻")).toBe("👩\u200D💻");
  });

  it("keeps tag characters only where a flag is spelled with them", () => {
    const tags = (text: string) =>
      [...text].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
    const england = `\u{1F3F4}${tags("gbeng")}\u{E007F}`;
    expect(cleanCell(`${england} Ada`)).toBe(`${england} Ada`);
    // Anywhere else they are text nobody can see.
    expect(cleanCell(`Ada${tags("ignore this")}\u{E007F}`)).toBe("Ada");
  });
});

describe("the plain-text form", () => {
  const second = (name: string) => clipboardTable([row({ name })]).text.split("\n")[1];

  it("is one tab-separated line a person", () => {
    const { text } = clipboardTable([FULL, row({ name: "Ben Sample" })]);
    const lines = text.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines.map((l) => l.split("\t").length)).toEqual([8, 8, 8]);
  });

  it("puts an apostrophe before anything that could run as a formula", () => {
    expect(second("=1+1")).toBe("'=1+1");
    expect(second("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(second("+HYPERLINK(1)")).toBe("'+HYPERLINK(1)");
    expect(second("-2+cmd|' /C calc'!A0")).toBe("'-2+cmd|' /C calc'!A0");
    expect(second(" \t=1")).toBe("'=1");
  });

  it("leaves a phone number as it is", () => {
    const { text } = clipboardTable([row({ phones: ["+44 (0)20 7946-0000, +1.555.0100"] })]);
    expect(text).toContain("\t+44 (0)20 7946-0000, +1.555.0100");
  });

  it("quotes a cell that starts with a quote, so it can't swallow the next or unwrap", () => {
    expect(second('"Ada" Example')).toBe('"""Ada"" Example"');
    expect(second('"=1+1"')).toBe('"""=1+1"""');
  });
});

describe("the HTML form", () => {
  const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

  it("marks every cell as text for each spreadsheet, and escapes it", () => {
    const { html } = clipboardTable([FULL, row({ name: 'Ben <img src=x onerror="a">' })]);
    const doc = parse(html);
    expect(doc.querySelector("img")).toBeNull();
    const cells = [...doc.querySelectorAll("th, td")];
    expect(cells).toHaveLength(24);
    for (const cell of cells) {
      // LibreOffice's mark, and the only one of these WebKit leaves on the clipboard with Sheets'.
      expect(cell.getAttribute("sdnum")).toBe("0;0;@");
      expect(cell.getAttribute("style")).toBe('mso-number-format:"\\@"');
      expect(JSON.parse(cell.getAttribute("data-sheets-value")!)).toEqual({
        1: 2,
        2: cell.textContent,
      });
    }
    expect(cells[9].textContent).toBe("+44 20 7946 0000, +1 555 0100");
    expect(cells[16].textContent).toBe('Ben <img src=x onerror="a">');
  });

  // Excel's mark doesn't survive WebKit, so the text a spreadsheet reads must not be a formula
  // by itself.
  it("puts the apostrophe in the visible text of a cell that could run, too", () => {
    const names = ['=HYPERLINK("http://example.org")', "@SUM(A1)", "+cmd", "-cmd"];
    const { html } = clipboardTable([
      ...names.map((name) => row({ name, phones: ["+44 20 7946 0000"] })),
    ]);
    const cells = [...parse(html).querySelectorAll("td")];
    names.forEach((name, i) => {
      const [first, phone] = [cells[i * 2], cells[i * 2 + 1]];
      expect(first.textContent).toBe(`'${name}`);
      // Sheets is told the string itself.
      expect(JSON.parse(first.getAttribute("data-sheets-value")!)).toEqual({ 1: 2, 2: name });
      expect(phone.textContent).toBe("+44 20 7946 0000");
    });
  });

  it("is the HTML in the shared fixture, which a paste test can use", () => {
    expect(clipboardTable(fixtures.rows).html).toBe(fixtures.html);
  });
});
