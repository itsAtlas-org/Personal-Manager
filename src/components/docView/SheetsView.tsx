// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A workbook, a Google Sheet or a CSV: the grid as the spreadsheet app shows it, one sheet at a time, with
// the letters and numbers that name a cell always in view.

import { memo, useMemo, useState, type CSSProperties } from "react";
import {
  align,
  color,
  within,
  type Cell,
  type CellStyle,
  type Sheet,
  type SheetsDoc,
} from "../../lib/docView";
import { LongRows } from "../LongRows";
import { cn } from "../ui/cn";
import { formatNumber } from "../../lib/format";
import { useRegionLocale } from "../../kit/lib/region";
import { say } from "../../kit/lib/words";

const ROW_PX = 22;
const NUMBERS_PX = 44;

export const SheetsView = memo(function SheetsView({
  doc,
  zoom,
  title,
}: {
  doc: SheetsDoc;
  zoom: number;
  title: string;
}) {
  useRegionLocale();
  const [at, setAt] = useState(0);
  const sheet = doc.sheets[at] ?? doc.sheets[0];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <Grid key={at} sheet={sheet} styles={doc.styles} zoom={zoom} label={sheet.name || title} />
      {doc.sheets.length > 1 && (
        <div role="group" aria-label={say("Sheets")} className="pm-view-tabs">
          {doc.sheets.map((s, i) => (
            <button
              key={i}
              type="button"
              aria-pressed={i === at}
              onClick={() => setAt(i)}
              className={cn(
                "pm-view-tab",
                i === at ? "bg-accent-soft text-ink" : "text-ink3 hover:text-ink",
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});

/** A, B … Z, AA: how spreadsheets name their columns. */
function letters(column: number): string {
  let out = "";
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  }
  return out;
}

const textOf = (cell: Cell | undefined) => (Array.isArray(cell) ? cell[0] : cell || "");

/** The widths of the columns: the file's own, and for the others what their first rows need. */
function widthsOf(sheet: Sheet): number[] {
  const count = sheet.rows.reduce((most, row) => Math.max(most, row.length), 0);
  const seen = sheet.rows.slice(0, 200);
  return Array.from({ length: count }, (_, c) => {
    const own = within(sheet.widths?.[c], 0, 600);
    if (own !== undefined) return own;
    const longest = seen.reduce((most, row) => Math.max(most, textOf(row[c]).length), 0);
    return Math.min(Math.max(longest * 7.2 + 14, 64), 320);
  });
}

type Covered = Map<string, [number, number] | null>;

/** For a cell that covers others, how many rows and columns; for one that is covered, null. */
function coveredBy(sheet: Sheet): Covered {
  const out: Covered = new Map();
  for (const [r, c, rows, columns] of sheet.merges ?? []) {
    // One that covers a whole column would be a million rows.
    const down = Math.min(rows, sheet.rows.length - r);
    if (down * columns > 20_000) continue;
    for (let y = r; y < r + down; y++) {
      for (let x = c; x < c + columns; x++) out.set(`${y}:${x}`, null);
    }
    out.set(`${r}:${c}`, [down, columns]);
  }
  return out;
}

function Grid({
  sheet,
  styles,
  zoom,
  label,
}: {
  sheet: Sheet;
  styles: CellStyle[];
  zoom: number;
  label: string;
}) {
  const widths = useMemo(() => widthsOf(sheet), [sheet]);
  const covered = useMemo(() => coveredBy(sheet), [sheet]);
  const rows = useMemo(() => sheet.rows.map((cells, n) => ({ cells, n })), [sheet]);
  const looks = useMemo(() => styles.map((s) => lookOf(s)), [styles]);
  const total = NUMBERS_PX + widths.reduce((sum, w) => sum + w, 0);

  if (sheet.rows.length === 0) {
    return <p className="p-3 text-sm text-ink3">{say("This sheet is empty.")}</p>;
  }
  return (
    <div
      className="pm-view-paper pm-view-grid-box"
      data-zoom-scroll
      tabIndex={0}
      role="region"
      aria-label={label}
      style={{ fontSize: `${zoom * 0.8125}rem` }}
    >
      <table className="pm-view-grid" style={{ width: total * zoom }}>
        <colgroup>
          <col style={{ width: NUMBERS_PX * zoom }} />
          {widths.map((w, c) => (
            <col key={c} style={{ width: w * zoom }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th />
            {widths.map((w, c) => (
              <th key={c} scope="col">
                {w > 0 && letters(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <LongRows
            items={rows}
            rowKey={(row) => row.n}
            rowPx={ROW_PX * zoom}
            gap={(ref, height) => (
              <tr ref={ref} style={{ height }}>
                <td colSpan={widths.length + 1} />
              </tr>
            )}
          >
            {(row) => (
              // Headings the file keeps on top; more than one row of them would take the reader's room.
              <tr key={row.n} className={cn(sheet.frozen === 1 && row.n === 0 && "pm-view-frozen")}>
                <th scope="row">{row.n + 1}</th>
                {widths.map((_, c) => {
                  const at = covered.size ? covered.get(`${row.n}:${c}`) : undefined;
                  if (at === null) return null;
                  return (
                    <GridCell
                      key={c}
                      cell={row.cells[c]}
                      // Words run on over an empty neighbour, as they do in a spreadsheet.
                      runsOn={!textOf(row.cells[c + 1])}
                      covers={at}
                      looks={looks}
                    />
                  );
                })}
              </tr>
            )}
          </LongRows>
        </tbody>
      </table>
      {sheet.of && (
        <p className="pm-view-cut">
          {say("Showing the first {n} of {of} rows.", {
            n: formatNumber(sheet.rows.length),
            of: formatNumber(sheet.of),
          })}
        </p>
      )}
    </div>
  );
}

function lookOf(style: CellStyle): { css: CSSProperties; wraps: boolean } {
  const css: CSSProperties = {};
  if (style.b) css.fontWeight = 600;
  if (style.i) css.fontStyle = "italic";
  const lines = [style.u && "underline", style.s && "line-through"].filter(Boolean).join(" ");
  if (lines) css.textDecoration = lines;
  css.color = color(style.c);
  css.backgroundColor = color(style.bg);
  css.textAlign = style.a === "left" ? "left" : align(style.a);
  const size = within(style.f, 6, 48);
  if (size) css.fontSize = `${size / 11}em`;
  return { css, wraps: style.w === true };
}

function GridCell({
  cell,
  runsOn,
  covers,
  looks,
}: {
  cell: Cell | undefined;
  runsOn: boolean;
  covers?: [number, number];
  looks: ReturnType<typeof lookOf>[];
}) {
  const text = textOf(cell);
  const [style, number] = Array.isArray(cell)
    ? [looks[cell[1]], cell[2] === 1]
    : [undefined, false];
  return (
    <td
      rowSpan={covers?.[0]}
      colSpan={covers?.[1]}
      title={text.length > 12 ? text : undefined}
      className={cn(
        number && "pm-view-number",
        style?.wraps ? "pm-view-wraps" : runsOn && !number && !covers && "pm-view-runs-on",
      )}
      style={style?.css}
    >
      {text}
    </td>
  );
}
