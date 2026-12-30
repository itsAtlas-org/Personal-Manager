// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading a statement file, over invented files in the shapes banks use: every line, name and amount here is
// made up.

import { describe, expect, it } from "vitest";
import { currencyIn, orderOf, pointOf, readCurrency, readDate, readMoney } from "./cells";
import { decode, readCsv } from "./csv";
import {
  asksOrder,
  findNames,
  guess,
  readLayout,
  readStatement,
  settle,
  type Layout,
} from "./layout";

const open = (text: string, known: readonly Layout[] = []) => {
  const rows = readCsv(text);
  const names = findNames(rows, known);
  return { rows, names, layout: { ...guess(rows, names, "GBP"), account: "Main" } };
};
const paid = (text: string, change: Partial<Layout> = {}) => {
  const { rows, names, layout } = open(text);
  const { payments, left } = readStatement(rows, names, { ...layout, ...change });
  return { rows: payments.map((p) => [p.day, p.amount, p.currency, p.text]), left };
};

const ONE = `Date,Description,Amount,Balance
28/11/2026,EXAMPLE MUSIC,-10.99,989.01
30/11/2026,"Riverside Gym, Example Town",-34.00,955.01
01/12/2026,Example Employer,"1,500.00","2,455.01"
`;

/** Lines above the names, money out and in apart, a comma before the cents, and a line under the table. */
const TWO = `Example account;1234
Period;01.11.2026 to 30.11.2026

Buchungstag;Valuta;Verwendungszweck;Soll;Haben
03.11.2026;04.11.2026;Example Zeitung;12,50;
17.11.2026;17.11.2026;Example Lohn;;1.234,56
Total;;;12,50;1.234,56
`;

/** Several currencies, a fee, a time beside the day, and a payment that isn't booked yet. */
const MANY = `Type,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
CARD_PAYMENT,2026-11-02 08:15:00,2026-11-03 10:00:00,Example Film,-7.99,0.00,EUR,COMPLETED,92.01
EXCHANGE,2026-11-04 09:00:00,2026-11-04 09:00:01,Example Exchange,-50.00,0.50,USD,COMPLETED,149.50
CARD_PAYMENT,2026-11-05 09:00:00,2026-11-06 09:00:01,Example Ramen,-1200,0,JPY,COMPLETED,8800
CARD_PAYMENT,2026-11-06 09:00:00,,Example Shop,-3.00,0.00,EUR,REVERTED,
`;

describe("a file as rows", () => {
  it("finds what parts the cells, and keeps quoted ones whole", () => {
    expect(readCsv('a,"b, c","d ""e"" f"\r\n1,2,3\r\n')).toEqual([
      { line: 1, cells: ["a", "b, c", 'd "e" f'] },
      { line: 2, cells: ["1", "2", "3"] },
    ]);
    expect(readCsv("a;b;c\n1,5;2,5;3,5\n4,5;5,5;6,5").map((r) => r.cells.length)).toEqual([
      3, 3, 3,
    ]);
    expect(readCsv("a\tb\n1\t2")[1].cells).toEqual(["1", "2"]);
    expect(readCsv("sep=;\na;b,c\n1;2")[0]).toEqual({ line: 2, cells: ["a", "b,c"] });
    expect(readCsv("just some words\nand more")).toEqual([]);
    expect(readCsv("")).toEqual([]);
  });

  it("a quote that is never closed belongs to the words, and a line in a quote is counted", () => {
    expect(readCsv('a,b\n1,"never closed\n2,y')).toHaveLength(3);
    const rows = readCsv('a,b\n1,"two\nlines"\n2,y');
    expect(rows[1].cells[1]).toBe("two lines");
    expect(rows[2].line).toBe(4);
  });

  it("reads the character sets banks still use", () => {
    expect(decode(new TextEncoder().encode("Caf\u00e9"))).toBe("Caf\u00e9");
    expect(decode(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80]))).toBe("Caf\u00e9 \u20ac");
    expect(decode(new Uint8Array([0xff, 0xfe, 0x41, 0x00])).replace("\ufeff", "")).toBe("A");
    expect(readCsv("\ufeffa,b\n1,2")[0].cells[0]).toBe("a");
  });
});

describe("a cell", () => {
  it("a day in either order, with a time, in words, or the year first", () => {
    expect(readDate("03/04/2026", "dmy")).toBe("2026-04-03");
    expect(readDate("03/04/2026", "mdy")).toBe("2026-03-04");
    for (const text of ["2026-04-03", "20260403", "3 Apr 2026", "Apr 3, 2026", "3. April 2026"]) {
      expect(readDate(text, "mdy"), text).toBe("2026-04-03");
    }
    expect(readDate("03.04.26", "dmy")).toBe("2026-04-03");
    expect(readDate("2026-04-03T08:15:00Z", "dmy")).toBe("2026-04-03");
    expect(readDate("03/04/2026 08:15", "dmy")).toBe("2026-04-03");
    expect(readDate("3 M\u00e4rz 2026", "dmy")).toBe("2026-03-03");
    for (const text of ["", "31/02/2026", "Total", "12.50", "2026", "Order 12 of 2026"]) {
      expect(readDate(text, "dmy"), text).toBeNull();
    }
  });

  it("the order comes from the column, and is asked when the column doesn't say", () => {
    expect(orderOf(["03/04/2026", "13/04/2026"])).toBe("dmy");
    expect(orderOf(["03/04/2026", "04/13/2026"])).toBe("mdy");
    expect(orderOf(["03/04/2026", "05/04/2026"])).toBeNull();
    expect(orderOf(["13/04/2026", "04/13/2026"])).toBeNull();
    expect(orderOf(["2026-04-03", "4 May 2026", "05/05/2026"])).toBe("any");
  });

  it("an amount with its sign, however it is written", () => {
    const read = (text: string, currency = "GBP") =>
      readMoney(text, currency, pointOf([text]) ?? null);
    expect(read("-10.99")).toBe(-1099);
    expect(read("\u221210,99")).toBe(-1099);
    expect(read("(1,234.50)")).toBe(-123450);
    expect(read("1.234,5")).toBe(123450);
    expect(read("12.00-")).toBe(-1200);
    expect(read("\u00a310.99 DR")).toBe(-1099);
    expect(read("-\u00a310.99")).toBe(-1099);
    expect(read("GBP 10.99")).toBe(1099);
    expect(read("1'234.50")).toBe(123450);
    expect(read("+5")).toBe(500);
    expect(read("1200", "JPY")).toBe(1200);
    expect(read("10.990000")).toBe(1099);
    expect(read("")).toBeUndefined();
    for (const text of ["free", "1.2.3,4", "12 months of it", "--"]) {
      expect(read(text), text).toBeNull();
    }
  });

  it("what a mark means comes from the whole column", () => {
    expect(pointOf(["1,234", "12,50"])).toBe(",");
    expect(pointOf(["1,234", "12.50"])).toBe(".");
    expect(pointOf(["1,234", "2,500"])).toBeNull();
    expect(readMoney("1,234", "GBP", null)).toBe(123400);
    expect(readMoney("1,234", "GBP", ",")).toBe(123);
  });

  it("a currency by its code or its sign", () => {
    expect(["gbp", "\u20ac", "pounds", ""].map(readCurrency)).toEqual(["GBP", "EUR", null, null]);
    expect(currencyIn(["\u00a31.00", "\u00a32.00"])).toBe("GBP");
    expect(currencyIn(["\u00a31.00", "\u20ac2.00"])).toBeNull();
  });
});

describe("a statement", () => {
  it("with one signed amount", () => {
    expect(paid(ONE)).toEqual({
      rows: [
        ["2026-11-28", -1099, "GBP", "EXAMPLE MUSIC"],
        ["2026-11-30", -3400, "GBP", "Riverside Gym, Example Town"],
        ["2026-12-01", 150000, "GBP", "Example Employer"],
      ],
      left: [],
    });
  });

  it("where money out has no minus", () => {
    const card = `Date,Description,Amount\n28/11/2026,EXAMPLE MUSIC,10.99\n29/11/2026,Refund,-5.00\n`;
    const amount = { kind: "one", column: 2, minusOut: false } as const;
    expect(paid(card, { amount }).rows.map((r) => r[1])).toEqual([-1099, 500]);
  });

  it("with lines above the names, money out and in apart, and a line under the table", () => {
    const { layout, names } = open(TWO);
    expect(names?.line).toBe(4);
    expect(layout).toMatchObject({ date: 0, text: 2, amount: { kind: "two", out: 3, in: 4 } });
    expect(paid(TWO, { currency: "EUR" })).toEqual({
      rows: [
        ["2026-11-03", -1250, "EUR", "Example Zeitung"],
        ["2026-11-17", 123456, "EUR", "Example Lohn"],
      ],
      left: [{ line: 7, why: "no date" }],
    });
  });

  it("with several currencies and a fee, which is money out too", () => {
    const { layout } = open(MANY);
    expect(layout).toMatchObject({ date: 2, text: 3, fee: 5, currencies: 6 });
    expect(paid(MANY)).toEqual({
      rows: [
        ["2026-11-03", -799, "EUR", "Example Film"],
        ["2026-11-04", -5050, "USD", "Example Exchange"],
        ["2026-11-06", -1200, "JPY", "Example Ramen"],
      ],
      left: [{ line: 5, why: "no date" }],
    });
    expect(paid(MANY, { feeInside: true }).rows[1][1]).toBe(-5000);
  });

  it("without names over the columns", () => {
    const { names, layout } = open(
      "28/11/2026,-10.99,EXAMPLE MUSIC\n29/11/2026,-3.00,Example Shop\n",
    );
    expect(names).toBeNull();
    expect(layout).toMatchObject({ date: 0, text: 2, amount: { column: 1 }, mark: "no names, 3" });
  });

  it("whose dates could be read two ways is asked about, and nothing is read before that", () => {
    const text = "Date,What,Amount\n03/04/2026,Example,-1.00\n05/04/2026,Example,-2.00\n";
    const { rows, names, layout } = open(text);
    expect(layout.order).toBeNull();
    expect(asksOrder(layout, rows, names)).toBe(true);
    expect(paid(text).rows).toEqual([]);
    expect(paid(text, { order: "mdy" }).rows[0][0]).toBe("2026-03-04");
    // What was said once is kept for such a file, and a file that says better wins.
    expect(settle({ ...layout, order: "mdy" }, rows, names).order).toBe("mdy");
    const sure = open("Date,What,Amount\n13/04/2026,Example,-1.00\n");
    expect(settle({ ...layout, order: "mdy" }, sure.rows, sure.names).order).toBe("dmy");
  });

  it("is known again by its names, wherever they are and whatever their case", () => {
    const { layout } = open(ONE);
    const again = readCsv(
      `Example account,1234,,\nMade on,1/2/2026,,\n${ONE.replace("Date", "DATE")}`,
    );
    expect(findNames(again, [layout])?.line).toBe(3);
  });

  it("a line with no amount, no currency or nothing paid is left out and said", () => {
    const text = `Date,Description,Amount,Currency\n28/11/2026,A one,-1.00,GBP\n28/11/2026,B two,,GBP\n28/11/2026,C three,-1.00,?\n28/11/2026,D four,0.00,GBP\n29/11/2026,E,-1.00,GBP\n30/11/2026,F,-1.00,GBP\n30/11/2026,G,-1.00,GBP\n`;
    expect(paid(text, { currencies: 3 }).left).toEqual([
      { line: 3, why: "no amount" },
      { line: 4, why: "no currency" },
      { line: 5, why: "nothing paid" },
    ]);
  });
});

it("a layout comes back from storage as it was, and anything else doesn't", () => {
  const { layout } = open(MANY);
  const kept = { ...layout, order: "dmy" as const };
  expect(readLayout(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
  for (const change of [
    { mark: "" },
    { date: -1 },
    { order: null },
    { amount: { kind: "one", column: 99, minusOut: true } },
    { amount: { kind: "three" } },
    { currency: "pounds" },
    { account: "" },
  ]) {
    expect(readLayout({ ...kept, ...change }), JSON.stringify(change)).toBeNull();
  }
});
