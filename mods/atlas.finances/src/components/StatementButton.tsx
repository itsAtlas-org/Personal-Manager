// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Choosing a statement file. It is read right here in the page: it goes nowhere, and only its payments are
// kept.

import { useRef } from "react";
import { Button } from "../../../../src/kit";
import { decode, FILE_MOST, readCsv, ROWS_MOST, type Row } from "../statement/csv";
import { say } from "../../../../src/kit/lib/words";

export interface StatementFile {
  name: string;
  rows: Row[];
}

const NO_TABLE = say(
  "Finances found no payments table in that file. It reads CSV files, which most banks offer where you download a statement.",
);

/** The rows of a chosen file, or what is wrong with it, in words. */
export async function openStatement(file: File): Promise<StatementFile | string> {
  if (file.size > FILE_MOST)
    return say("That file is too large for a statement. Choose a shorter period.");
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return say("That file couldn't be opened.");
  }
  // A PDF, or a spreadsheet's own file, would be read as gibberish.
  const start = String.fromCharCode(...bytes.slice(0, 4));
  if (start === "%PDF" || start.startsWith("PK") || start.startsWith("\u00d0\u00cf"))
    return NO_TABLE;
  const rows = readCsv(decode(bytes));
  if (rows.length === 0) return NO_TABLE;
  if (rows.length > ROWS_MOST) return say("That file has too many lines. Choose a shorter period.");
  return { name: file.name, rows };
}

export function StatementButton({
  onOpen,
  onProblem,
}: {
  onOpen: (file: StatementFile) => void;
  onProblem: (words: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button data-help="finances-statements" onClick={() => input.current?.click()}>
        {say("Add a bank statement")}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".csv,.txt,.tsv,text/csv,text/plain"
        aria-label={say("A bank statement file")}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // The same file can be chosen again after this.
          const field = event.target;
          if (!file) return;
          void openStatement(file).then((read) => {
            field.value = "";
            if (typeof read === "string") onProblem(read);
            else onOpen(read);
          });
        }}
      />
    </>
  );
}
