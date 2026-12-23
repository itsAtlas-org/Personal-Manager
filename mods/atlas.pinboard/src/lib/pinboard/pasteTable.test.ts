// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A table pasted into a rich note, from a spreadsheet or from the People tab of PM ("Copy as table").
// Their cells carry attributes for spreadsheets, which must not show up in the note.

import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { describe, expect, it } from "vitest";
import { parseNote, roundTrips, serializeNote } from "./richNote";

const cell = (tag: string, value: string) =>
  `<${tag} style='mso-number-format:"\\@"' data-sheets-value="{&quot;1&quot;:2,&quot;2&quot;:&quot;${value}&quot;}">${value}</${tag}>`;
const row = (tag: string, values: string[]) =>
  `<tr>${values.map((v) => cell(tag, v)).join("")}</tr>`;
const HTML = `<meta charset="utf-8"><google-sheets-html-origin><table><tbody>${row("th", ["Name", "Phone", "Email", "Company", "Address", "Birthday"])}${row("td", ["Ada Example", "+44 20 7946 0000", "ada@example.org", "A | B &lt;c&gt;", "1 Example Street, Exampleton", "05-04-1990"])}</tbody></table></google-sheets-html-origin>`;

describe("pasting a copied table of people", () => {
  it("makes a clean table in the note", () => {
    const view = new EditorView(document.createElement("div"), {
      state: EditorState.create({ doc: parseNote("") }),
    });
    // jsdom has no ClipboardEvent for it to make.
    view.pasteHTML(HTML, new Event("paste") as ClipboardEvent);
    const note = serializeNote(view.state.doc);
    view.destroy();

    const cells = note
      .trim()
      .split("\n")
      .filter((line) => !/^[\s|:-]+$/.test(line))
      .map((line) =>
        line
          .split(/(?<!\\)\|/)
          .slice(1, -1)
          .map((cell) => cell.trim()),
      );
    expect(cells).toEqual([
      ["Name", "Phone", "Email", "Company", "Address", "Birthday"],
      [
        "Ada Example",
        "+44 20 7946 0000",
        expect.stringContaining("ada@example.org"),
        "A \\| B <c>",
        "1 Example Street, Exampleton",
        "05-04-1990",
      ],
    ]);
    // Nothing of the marks for spreadsheets ends up in the note, and it reopens as it was saved.
    expect(note).not.toMatch(/mso|data-sheets/);
    expect(roundTrips(note)).toBe(true);
  });
});
