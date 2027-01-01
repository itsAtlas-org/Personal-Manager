// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading a table that is kept as text, one line to a row (.csv).

/** The cells of a table, line by line. A cell in quotes can hold the separator, a line break, and a quote as
 *  two. A quote that never ends takes only its own line with it. */
export function cells(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  while (at < text.length) {
    let cell = "";
    let end = at;
    if (text[at] === '"') {
      let close = at + 1;
      for (;;) {
        close = text.indexOf('"', close);
        if (close < 0 || text[close + 1] !== '"') break;
        close += 2;
      }
      if (close >= 0) {
        cell = text.slice(at + 1, close).replace(/""/g, '"');
        end = close + 1;
      }
    }
    // What follows the quotes, or all of a cell without them.
    let stop = end;
    while (stop < text.length && text[stop] !== separator && text[stop] !== "\n") stop += 1;
    row.push((cell + text.slice(end, stop)).trim());
    at = stop + 1;
    if (stop >= text.length || text[stop] === "\n") {
      rows.push(row);
      row = [];
    }
  }
  if (row.length > 0) rows.push([...row, ""]);
  return rows.filter((r) => r.some((c) => c !== ""));
}
