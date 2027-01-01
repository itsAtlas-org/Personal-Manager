// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

// Two pages in one test, with a link between them that takes its time.

import { expect, it } from "vitest";
import { LIB_IDS, type LibId } from "./libs";
import { LiveDocs } from "./live";
import { DocMeasure, ranked, type LibResult } from "./measure";
import { unpack, type Carrier, type Message } from "./wire";

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function link(ms: number) {
  const state = { open: true };
  const ears: ((body: Uint8Array) => void)[] = [() => {}, () => {}];
  const side = (me: number): Carrier => ({
    send: async (_channel, body) => {
      if (!state.open) throw new Error("closed");
      const copy = body.slice();
      setTimeout(() => ears[1 - me](copy), ms);
    },
    onMessage: (hear) => void (ears[me] = hear),
  });
  return { state, sides: [side(0), side(1)] as const };
}

const into = (to: { hear(m: Message): Promise<void> }) => (body: Uint8Array) => {
  const message = unpack(body);
  if (message) void to.hear(message);
};

it("measures all three, and each ends with the same document on both sides", async () => {
  const { sides } = link(8);
  const amount = { alone: 20, both: 20, apart: 30, gap: 3, paragraphs: 10 };
  const [host, guest] = sides.map((side) => new DocMeasure(side, amount));
  sides[0].onMessage(into(host));
  sides[1].onMessage(into(guest));
  const results = await host.run(() => {});
  for (const result of results) {
    expect(result.fault).toBeUndefined();
    expect([result.lib, result.same]).toEqual([result.lib, true]);
    expect(result.keyUsual).toBeGreaterThan(15);
    expect(result.keyBytes).toBeGreaterThan(5);
    expect(result.apartBytes).toBeGreaterThan(30);
    expect(result.storedBytes).toBeGreaterThan(500);
  }
  expect(ranked(results)).toHaveLength(3);
}, 30_000);

it("leaves out a library that lost something", () => {
  const good = { lib: "yjs", same: true, keyUsual: 100, workHere: 1, workThere: 1, keyBytes: 20 };
  const list = [good, { ...good, lib: "loro", same: false }] as unknown as LibResult[];
  expect(ranked(list).map((r) => r.lib)).toEqual(["yjs"]);
});

it("shows both people a paragraph both changed while apart, and one choice settles it for both", async () => {
  const { state, sides } = link(4);
  const boxes = [0, 1].map(
    () => new Map(LIB_IDS.map((id) => [id, document.createElement("div")] as const)),
  );
  const pages = sides.map(
    (side, n) =>
      new LiveDocs(
        side,
        (id) => boxes[n].get(id)!,
        () => {},
      ),
  );
  sides.forEach((side, n) => side.onMessage(into(pages[n])));
  await pages[0].begin(["Plan", "The budget is 500 pounds.", "We meet on Friday."]);
  pages.forEach((page) => page.setOpen(true));
  await sleep(150);
  const view = (n: number, id: LibId) => pages[n]["docs"].get(id)!.editor.view;
  const replace = (n: number, id: LibId, was: string, now: string) => {
    view(n, id).state.doc.descendants((node, pos) => {
      const found = node.isText ? node.text!.indexOf(was) : -1;
      if (found < 0) return;
      view(n, id).dispatch(
        view(n, id).state.tr.insertText(now, pos + found, pos + found + was.length),
      );
    });
  };
  for (const id of LIB_IDS) expect(boxes[1].get(id)!.textContent).toContain("500");

  // Together: it goes over at once, and nothing clashes.
  for (const id of LIB_IDS) replace(1, id, "Friday", "Monday");
  await sleep(100);
  for (const id of LIB_IDS) expect(boxes[0].get(id)!.textContent).toContain("Monday");

  state.open = false;
  pages.forEach((page) => page.setOpen(false));
  for (const id of LIB_IDS) {
    replace(0, id, "500", "650");
    replace(1, id, "500", "800");
    replace(1, id, "Plan", "Our plan");
  }
  await sleep(50);
  // It comes back for a moment in which nothing gets through, and the two don't notice at the same time.
  pages.forEach((page) => page.setOpen(true));
  await sleep(20);
  pages.forEach((page) => page.setOpen(false));
  state.open = true;
  pages[1].setOpen(true);
  await sleep(50);
  pages[0].setOpen(true);
  await sleep(200);
  for (const [n, page] of pages.entries()) {
    expect(page.found.map((c) => c.lib).sort()).toEqual([...LIB_IDS].sort());
    for (const clash of page.found) {
      expect(clash.mine).toBe(`The budget is ${n ? 800 : 650} pounds.`);
      expect(clash.theirs).toBe(`The budget is ${n ? 650 : 800} pounds.`);
    }
  }
  for (const clash of [...pages[0].found]) pages[0].settle(clash, clash.theirs);
  await sleep(150);
  for (const n of [0, 1])
    for (const id of LIB_IDS)
      expect([n, id, boxes[n].get(id)!.textContent]).toEqual([
        n,
        id,
        "Our planThe budget is 800 pounds.We meet on Monday.",
      ]);
  expect(pages[1].found.every((c) => c.settled && !c.settled.here)).toBe(true);
});
