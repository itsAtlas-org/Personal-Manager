// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Quotes out of a document, as a person takes them from it. The document is invented.

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { boot, type Running } from "../frame/boot";
import { connectPm } from "../lib/pm";
import { refuse, memoryPm, type MemoryPm } from "../testing";
import { guessColumns } from "../quotes/fromDocument";

let pm: MemoryPm;
let running: Running | null;

beforeEach(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  pm = await memoryPm({
    answers: {
      "theme.get": { vars: {}, mode: "dark" },
      "focus.panel.set": { count: 1 },
      "ui.pickDocumentText": null,
    },
  });
  await act(async () => {
    running = await boot({ doc: document, win: window, connect: async () => pm.host });
    await pm.quiet();
  });
});
afterEach(() => {
  act(() => running?.root.unmount());
  cleanup();
  connectPm(null);
});

const press = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await pm.quiet();
  });
const choose = (label: string, option: string) => {
  const select = screen.getByLabelText<HTMLSelectElement>(label);
  const value = within(select).getByRole<HTMLOptionElement>("option", { name: option }).value;
  fireEvent.change(select, { target: { value } });
};
const hand = (lines: string[], cut = false) =>
  act(async () => {
    pm.emit("document.text", { key: "k", title: "Words", text: lines.join("\n"), cut });
    await pm.quiet();
  });
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Add quotes" }).value;
const kept = () =>
  (
    pm.storage.get("quotes")?.value as { quotes: { text: string; author: string }[] } | undefined
  )?.quotes.map(({ text, author }) => [text, author]);

const LONG = "x".repeat(201);
const DOCUMENT = [
  "From a page.",
  "",
  "## Reading list",
  "",
  "| Book | Who |",
  "| --- | --- |",
  "| A book | C. Person |",
  "",
  "## Words to keep",
  "",
  "| Mood | Zitat | Autor |",
  "| --- | --- | --- |",
  "| Calm | Slow is **smooth** | A. Person |",
  "| Busy | [Start small](./doc-1.md) |  |",
  "| Busy | Rest counts \u2014 D. Person |  |",
  `| Long | ${LONG} | B. Person |`,
  "| Empty |  | E. Person |",
];

it("asks PM for its list, and says so when PM can't show it", async () => {
  await press("From a document…");
  expect(pm.of("ui.pickDocumentText")).toHaveLength(1);
  expect(screen.queryByRole("dialog")).toBeNull();
  pm.answer("ui.pickDocumentText", refuse("MOD-5001", "PM can't show its list now."));
  await press("From a document…");
  expect(screen.getByRole("status").textContent).toContain("PM can't show its list now.");
});

it("takes the quotes from the table and the columns the person says", async () => {
  await hand(DOCUMENT);
  choose("Take them from", "Words to keep (5 rows)");
  // Found by their names.
  expect(screen.getByLabelText<HTMLSelectElement>("The quote is in").value).toBe("1");
  expect(screen.getByLabelText<HTMLSelectElement>("The author is in").value).toBe("2");
  expect(
    within(screen.getByRole("list", { name: "The first of them" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["Slow is smooth \u2014 A. Person", "Start small", "Rest counts \u2014 D. Person"]);
  expect(screen.getByText(/^1 is too long/)).toBeTruthy();
  expect(kept()).toBeUndefined();

  await press("Add 3 quotes");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(kept()).toEqual([
    ["Slow is smooth", "A. Person"],
    ["Start small", ""],
    ["Rest counts", "D. Person"],
  ]);
  expect(box()).toBe(`${LONG} \u2014 B. Person`);

  // The same once more adds nothing twice.
  await hand(DOCUMENT);
  choose("Take them from", "Words to keep (5 rows)");
  choose("The quote is in", "Mood");
  await press("Add 5 quotes");
  expect(kept()?.map(([text]) => text)).toEqual([
    "Slow is smooth",
    "Start small",
    "Rest counts",
    "Calm",
    "Busy",
    "Long",
    "Empty",
  ]);
});

it("puts the text of a document without a table in the box, beside what is there", async () => {
  fireEvent.change(screen.getByRole("textbox", { name: "Add quotes" }), {
    target: { value: "Mine" },
  });
  await hand(["# Words", "", "- **Slow** is smooth \u2014 A. Person", "- cut in the mid"], true);
  expect(screen.getByText(/no table in this document/)).toBeTruthy();
  expect(screen.getByText(/only its first part is here/)).toBeTruthy();
  await press("Put it in the box");
  expect(box()).toBe("Mine\nWords\n\n- Slow is smooth \u2014 A. Person");
  expect(kept()).toBeUndefined();
});

it("leaves everything as it is when the person cancels, or PM says something else", async () => {
  await hand(DOCUMENT);
  await press("Cancel");
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => {
    pm.emit("document.text", { title: "No text" });
    await pm.quiet();
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(box()).toBe("");
});

it("guesses the column with the most in it where no name helps", () => {
  const table = { title: "", columns: ["No", "", "Year"], rows: [["1", "Slow is smooth", "2019"]] };
  expect(guessColumns(table)).toEqual({ quote: 1, author: -1 });
  // Named so, but empty.
  const empty = { title: "", columns: ["Quote", "Words"], rows: [["", "Slow is smooth"]] };
  expect(guessColumns(empty).quote).toBe(1);
});
