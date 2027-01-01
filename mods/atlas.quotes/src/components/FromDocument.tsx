// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Quotes out of the document the person picked: which table, which column has the quote and which the author, and a
// look at the first few. What isn't in a table goes into the box as text. Nothing is added before they press Add.

import { useId, useMemo, useState, type ReactNode } from "react";
import { Button, Dialog, Select } from "../../../../src/kit";
import {
  tablesIn,
  wholeLines,
  wordsIn,
  type HandedDocument,
} from "../../../../src/kit/lib/documentTables";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { NO_COLUMN, guessColumns, quotesIn, type Columns } from "../quotes/fromDocument";
import { lineOf, type Pasted } from "../quotes/read";

/** So many are shown before they are added. */
const SHOWN = 3;
/** The choice that is no table. */
const TEXT = -1;

function Choose({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-ink2">
        {label}
      </label>
      <Select
        id={id}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full"
      >
        {children}
      </Select>
    </div>
  );
}

const rowsText = (n: number) => sayCount(n, "{n} row", "{n} rows");
const quotesText = (n: number) => sayCount(n, "{n} quote", "{n} quotes");

export function FromDocument({
  paper,
  onAdd,
  onText,
  onClose,
}: {
  paper: HandedDocument;
  onAdd: (read: Pasted) => void;
  /** Its text, for the box. */
  onText: (text: string) => void;
  onClose: () => void;
}) {
  const { tables, words } = useMemo(() => {
    const text = wholeLines(paper.text, paper.cut);
    return {
      tables: tablesIn(text),
      // A heading is a line like any other in the box.
      words: wordsIn(text, false).replace(/^#+ /gm, ""),
    };
  }, [paper]);
  const [from, setFrom] = useState(tables.length > 0 ? 0 : TEXT);
  /** What they chose themselves, for the table it was chosen for. */
  const [chosen, setChosen] = useState<Columns | null>(null);

  const table = tables[from];
  const columns = table && (chosen ?? guessColumns(table));
  const read = table && columns && quotesIn(table, columns);
  const names = table?.columns.map((name, n) => name || say("Column {n}", { n: n + 1 })) ?? [];
  const choices = tables.length + (words === "" ? 0 : 1);

  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Quotes from “{title}”", { title: paper.title })}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          {read ? (
            <Button
              variant="primary"
              disabled={read.quotes.length + read.left.length === 0}
              onClick={() => onAdd(read)}
            >
              {say("Add {quotes}", { quotes: quotesText(read.quotes.length) })}
            </Button>
          ) : (
            <Button variant="primary" disabled={words === ""} onClick={() => onText(words)}>
              {say("Put it in the box")}
            </Button>
          )}
        </>
      }
    >
      <div className="mt-4 space-y-4 text-sm leading-relaxed text-ink2">
        {paper.cut && (
          <p>
            {say(
              "This document is longer than PM hands over at once, so only its first part is here. Paste the rest into the box.",
            )}
          </p>
        )}
        {choices > 1 && (
          <Choose
            label={say("Take them from")}
            value={from}
            onChange={(next) => {
              setFrom(next);
              setChosen(null);
            }}
          >
            {tables.map(({ title, rows }, n) => (
              <option key={n} value={n}>
                {say("{table} ({rows})", {
                  table: title || say("Table {n}", { n: n + 1 }),
                  rows: rowsText(rows.length),
                })}
              </option>
            ))}
            {words !== "" && <option value={TEXT}>{say("The text outside the tables")}</option>}
          </Choose>
        )}
        {columns && names.length > 1 && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Choose
              label={say("The quote is in")}
              value={columns.quote}
              onChange={(quote) =>
                setChosen({ quote, author: columns.author === quote ? NO_COLUMN : columns.author })
              }
            >
              {names.map((name, n) => (
                <option key={n} value={n}>
                  {name}
                </option>
              ))}
            </Choose>
            <Choose
              label={say("The author is in")}
              value={columns.author}
              onChange={(author) => setChosen({ ...columns, author })}
            >
              <option value={NO_COLUMN}>{say("No column of its own")}</option>
              {names.map((name, n) =>
                n === columns.quote ? null : (
                  <option key={n} value={n}>
                    {name}
                  </option>
                ),
              )}
            </Choose>
          </div>
        )}
        {read ? (
          <Look read={read} />
        ) : (
          <p>
            {tables.length === 0 && `${say("There is no table in this document.")} `}
            {say("Its text goes into the box, where you can take out what isn't a quote.")}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function Look({ read: { quotes, left } }: { read: Pasted }) {
  const more = quotes.length - SHOWN;
  return (
    <>
      <ul
        aria-label={say("The first of them")}
        className="space-y-2 border-l-2 border-rule pl-3 text-ink"
      >
        {quotes.slice(0, SHOWN).map((quote, n) => (
          <li key={n} className="break-words">
            {lineOf(quote)}
          </li>
        ))}
      </ul>
      {more > 0 && <p>{sayCount(more, "And {n} more.", "And {n} more.")}</p>}
      {left.length > 0 && (
        <p>
          {sayCount(
            left.length,
            "{n} is too long and goes into the box, so that you can shorten it.",
            "{n} are too long and go into the box, so that you can shorten them.",
          )}
        </p>
      )}
      {quotes.length + left.length === 0 && <p>{say("There is nothing in that column.")}</p>}
    </>
  );
}
