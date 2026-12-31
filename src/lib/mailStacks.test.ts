// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  between,
  mailLines,
  MOST_PICKED,
  pick,
  sharedTags,
  talkers,
  together,
  unfold,
  without,
} from "./mailStacks";
import type { MailRow } from "./types";

const row = (id: number, over: Partial<MailRow> = {}): MailRow => ({
  id,
  source_id: "mail:mia@example.org",
  folder: "Inbox",
  from: { name: "Tom Reyes", address: "tom@pier4.example" },
  to: [],
  subject: `Subject ${id}`,
  snippet: "",
  labels: [],
  tags: [],
  received_at: "2026-12-29T08:00:00Z",
  unread: false,
  read_there: false,
  flagged: false,
  answered: false,
  files: 0,
  ...over,
});
const boat = { id: 1, name: "Boat" };
const bills = { id: 2, name: "Bills" };
const rows = [row(9, { rest: [row(7), row(4)] }), row(8)];
const none = new Set<number>();
const ids = (list: readonly { mail: MailRow }[]) => list.map((l) => l.mail.id);

describe("the lines", () => {
  it("are one for a conversation, and one for each of its mails when it is open", () => {
    const folded = mailLines(rows, none);
    expect(ids(folded)).toEqual([9, 8]);
    expect(folded[0]).toMatchObject({ of: 3, open: false, under: false });
    expect(folded[0].stack.map((m) => m.id)).toEqual([9, 7, 4]);
    const open = mailLines(rows, unfold(none, rows[0], true));
    expect(ids(open)).toEqual([9, 7, 4, 8]);
    expect(open.map((l) => [l.stack.length, l.of, l.under])).toEqual([
      [1, 3, false],
      [1, 1, true],
      [1, 1, true],
      [1, 1, false],
    ]);
    expect(unfold(new Set([9, 7, 4, 8]), rows[0], false)).toEqual(new Set([8]));
  });

  it("let the next mail of a conversation stand for it when the first is gone, still open", () => {
    const opened = unfold(none, rows[0], true);
    const left = without(rows, new Set([9, 8]));
    expect(ids(mailLines(left, opened))).toEqual([7, 4]);
    expect(ids(mailLines(left, none))).toEqual([7]);
    expect(without(rows, new Set([9, 7, 4]))).toEqual([rows[1]]);
  });

  it("say of all their mails what one row has to", () => {
    const mails = [
      row(3, { to: [{ name: "Ann", address: "ann@example.org" }], labels: ["Trips"] }),
      row(2, { unread: true, files: 2, tags: [boat], labels: ["Trips", "Bills"] }),
      row(1, { from: { name: "", address: "ann@example.org" }, files: 1, tags: [boat, bills] }),
    ];
    const [line] = mailLines([{ ...mails[0], rest: mails.slice(1) }], none);
    expect(together(line)).toMatchObject({
      id: 3,
      unread: true,
      files: 3,
      labels: ["Trips", "Bills"],
      tags: [boat, bills],
    });
    expect(talkers(mails)).toBe("ann@example.org, Tom Reyes, you");
    expect(sharedTags(mails.slice(1))).toEqual([boat]);
    expect(sharedTags(mails)).toEqual([]);
  });
});

describe("picking", () => {
  it("takes all mails of a row, and lets go of them when it had them all", () => {
    expect(pick(new Set([7]), [9, 7, 4])).toEqual(new Set([9, 7, 4]));
    expect(pick(new Set([9, 7, 4, 8]), [9, 7, 4])).toEqual(new Set([8]));
  });

  it("goes from one row to another, whichever is first", () => {
    const lines = mailLines([...rows, row(3)], none);
    expect(between(lines, 9, 8)).toEqual([9, 7, 4, 8]);
    expect(between(lines, 3, 8)).toEqual([8, 3]);
    expect(between(lines, 99, 8)).toEqual([]);
  });

  it("stops at what one press may name", () => {
    const many = Array.from({ length: MOST_PICKED + 20 }, (_, i) => i);
    expect(pick(none, many, true).size).toBe(MOST_PICKED);
  });
});
