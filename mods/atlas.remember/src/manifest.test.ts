// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page and the manifest agree: the calls the source names are the ones a run through the whole page
// makes, each covered by a permission the manifest asks for and none asked for that nothing uses.

import { act, fireEvent, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import tableRs from "../../../src-tauri/src/mods/api/table.rs?raw";
import { PICK_PEOPLE_CALL } from "../../../src/kit/peoplePick";
import manifest from "../manifest.json";
import { boot } from "./frame/boot";
import { connectPm } from "./lib/pm";
import { fact } from "./recall/testing";
import { memoryPm, type MemoryPm } from "./testing";

const RAW = import.meta.glob("./**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The page's own sources without their comment lines: prose that names a call is not a use of it. */
const CODE = Object.entries(RAW)
  .filter(
    ([path]) =>
      !/\.test\.tsx?$/.test(path) && path !== "./testing.ts" && path !== "./recall/testing.ts",
  )
  .map(([, text]) =>
    text
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n"),
  )
  .join("\n");

/** The dispatch table's calls, name to permission. */
const calls = new Map<string, string>(
  Array.from(
    tableRs
      .slice(0, tableRs.indexOf("#[cfg(test)]"))
      .matchAll(/\b(?:call|family_call|experimental_call)\(\s*"([\w.]+)",\s*"([\w.]+)"/g),
  ).map((m) => [m[1], m[2]]),
);
const named = [...calls.keys()]
  .filter((name) => CODE.includes(`"${name}"`) || name === PICK_PEOPLE_CALL)
  .sort();

let run: MemoryPm;
const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await run.quiet();
  });

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const question = { question: "What is a cell?", answer: "The smallest unit of life" };
  run = await memoryPm({
    answers: {
      "theme.get": { vars: {}, mode: "dark" },
      "ui.where": { on: "tab", line: null },
      "calendar.agenda": { events: [] },
      "focus.panel.set": { count: 1 },
      "assistant.things.set": { orders: [] },
      "ui.pickPeople": { opened: true },
      "ui.pickDocumentText": { opened: true },
      "ai.complete": { text: JSON.stringify({ questions: [question] }) },
    },
  });
  await act(async () => {
    await boot({ doc: document, win: window, connect: async () => run.host });
    await run.quiet();
  });
  const tell = (name: "people.picked" | "document.text", payload: unknown) =>
    act(async () => {
      run.emit(name, payload);
      await run.quiet();
    });
  await press("People");
  const person = { key: "c1", name: "Ada Quist", facts: [fact("work", "Fennel Bikes")] };
  await tell("people.picked", { people: [person], last: true });
  await press("From a document");
  await tell("document.text", { key: "d1", title: "Cells", text: "Words.", cut: false });
  await press("Let an AI write questions");
  await press("Add 1");
  act(() => void window.dispatchEvent(new Event("pagehide")));
  connectPm(null);
});

describe("what the page does is covered by what the manifest asks for", () => {
  it("the calls the source names are the calls a run makes", () => {
    expect(run.methods().sort()).toEqual(named);
    expect(manifest.answersSuspend).toBe(CODE.includes('"lifecycle.suspend"'));
  });

  it("every permission they need is declared, and none that nothing uses", () => {
    const needed = new Set(["ui.tab", ...run.methods().map((name) => calls.get(name) ?? "")]);
    expect(manifest.permissions.map((p) => p.id).sort()).toEqual([...needed].sort());
  });

  it("keeps people under a key PM's assistant doesn't read, and everything for the backup", () => {
    expect(manifest.data.keys).toEqual([
      { key: "sets", class: "content" },
      { key: "cards-1", class: "content" },
      { key: "private-recall-1", class: "content" },
      { key: "private-people", class: "content" },
      { key: "settings", class: "content" },
    ]);
    const stored = run.of("storage.set").map((c) => c.args as { key: string; value: unknown });
    expect(new Set(stored.map(({ key }) => key))).toEqual(
      new Set(["sets", "cards-1", "private-people"]),
    );
    for (const { key, value } of stored) {
      expect(JSON.stringify(value).includes("Ada Quist")).toBe(key === "private-people");
    }
    expect(JSON.stringify(run.of("ai.complete"))).not.toMatch(/Ada Quist|Fennel/);
    expect(JSON.stringify(run.of("assistant.things.set"))).not.toMatch(/Ada Quist|Fennel/);
  });

  it("has help for every part of the page that points at one, and no other", () => {
    const anchors = new Set(Array.from(CODE.matchAll(/data-help="([^"]*)"/g)).map((m) => m[1]));
    expect(manifest.contributions.help.map((h) => h.id).sort()).toEqual([...anchors].sort());
  });
});
