// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole page over a fake PM: adding, changing, taking out and putting back, what PM is told, and what
// happens when PM can't read, or won't write, the list.

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostError } from "../../../../src/kit/host";
import errorRs from "../../../../src-tauri/src/mods/api/error.rs?raw";
import { STALE_REVISION, connectPm } from "../lib/pm";
import { TEXT_MOST, writeQuotes, type Quote } from "../quotes/read";
import { memoryPm, refuse, type MemoryPm } from "../testing";
import { boot, NO_ANSWER, NOT_FRAMED } from "./boot";

const leave = () => act(() => void window.dispatchEvent(new Event("pagehide")));
afterEach(() => {
  leave();
  cleanup();
  connectPm(null);
});

const KEPT: Quote[] = [
  { id: "a", text: "First kept", author: "Someone" },
  { id: "b", text: "Second kept", author: "" },
];

async function open(kept: unknown = writeQuotes(KEPT)): Promise<MemoryPm> {
  document.body.innerHTML = '<div id="root"></div>';
  const pm = await memoryPm({
    seed: kept === undefined ? {} : { quotes: kept },
    answers: { "theme.get": { vars: {}, mode: "dark" }, "focus.panel.set": { count: 0 } },
  });
  await act(async () => {
    await boot({ doc: document, win: window, connect: async () => pm.host });
    await pm.quiet();
  });
  return pm;
}
const press = (pm: MemoryPm, name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
    await pm.quiet();
  });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Add quotes" }).value;
const shown = () =>
  within(screen.getByRole("list"))
    .getAllByRole("listitem")
    .map((li) => [...li.querySelectorAll("p")].map((p) => p.textContent).join(" | "));
const told = (pm: MemoryPm) =>
  pm
    .of("focus.panel.set")
    .slice(-1)
    .flatMap((c) => (c.args as { items: { text: string; detail?: string }[] }).items)
    .map((i) => (i.detail === undefined ? i.text : `${i.text} | ${i.detail}`));
const kept = (pm: MemoryPm) =>
  (pm.storage.get("quotes")?.value as { quotes: Quote[] }).quotes.map((q) => q.text);

describe("the list", () => {
  it("begins empty, and PM is given what is added once it is kept", async () => {
    const pm = await open(null);
    expect(screen.getByText(/^No quotes yet/)).toBeTruthy();
    type("Add quotes", "One \u2014 A. Person\nTwo");
    await press(pm, "Add");
    expect(shown()).toEqual(["Two", "One | A. Person"]);
    expect(kept(pm)).toEqual(["One", "Two"]);
    expect(told(pm)).toEqual(["One | A. Person", "Two"]);
    const order = pm.calls.map((c) => c.method);
    expect(order.lastIndexOf("focus.panel.set")).toBeGreaterThan(order.indexOf("storage.set"));
    expect(box()).toBe("");
  });

  it("gives PM the list again each time it is opened", async () => {
    const pm = await open();
    expect(told(pm)).toEqual(["First kept | Someone", "Second kept"]);
    expect(pm.of("storage.set")).toEqual([]);
  });

  it("leaves in the box what is too long, and says so and what was there already", async () => {
    const pm = await open();
    const long = "x".repeat(TEXT_MOST + 1);
    type("Add quotes", `New\n${long}\nSecond kept`);
    await press(pm, "Add");
    expect(kept(pm)).toEqual(["First kept", "Second kept", "New"]);
    expect(box()).toBe(long);
    expect(screen.getByRole("status").textContent).toMatch(/200 characters.*1 quote was there/);
  });

  it("changes one, which keeps its place and its id", async () => {
    const pm = await open();
    await press(pm, "Edit: First kept");
    type("Quote", "");
    await press(pm, "Save");
    expect(screen.getByRole("alert").textContent).toBe("Write the quote first.");
    type("Quote", " First, better ");
    type("Author", "");
    await press(pm, "Save");
    expect(shown()).toEqual(["Second kept", "First, better"]);
    expect(pm.storage.get("quotes")?.value).toEqual(
      writeQuotes([{ id: "a", text: "First, better", author: "" }, KEPT[1]]),
    );
  });

  it("takes one out and puts it back where it was", async () => {
    const pm = await open();
    await press(pm, "Remove: First kept");
    expect(kept(pm)).toEqual(["Second kept"]);
    expect(told(pm)).toEqual(["Second kept"]);
    expect(document.activeElement?.tagName).toBe("MAIN");
    await press(pm, "Undo");
    expect(kept(pm)).toEqual(["First kept", "Second kept"]);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("when PM", () => {
  it("says another window wrote first, the change is made again on top of that", async () => {
    expect(errorRs).toContain(`Self::StaleRevision => "${STALE_REVISION}"`);
    const pm = await open();
    pm.storage.set("quotes", {
      value: writeQuotes([...KEPT, { id: "c", text: "Theirs", author: "" }]),
      revision: 7,
    });
    await press(pm, "Remove: First kept");
    expect(kept(pm)).toEqual(["Second kept", "Theirs"]);
  });

  it("won't keep a change, the page says why and shows what is kept", async () => {
    const pm = await open();
    pm.answer("storage.set", refuse("MOD-3001", "PM is out of room."));
    await press(pm, "Remove: First kept");
    expect(screen.getByRole("status").textContent).toContain("PM is out of room.");
    expect(shown()).toEqual(["Second kept", "First kept | Someone"]);
    expect(pm.of("focus.panel.set")).toHaveLength(1);
  });

  it("holds a list this version can't read, it is left alone", async () => {
    const pm = await open({ v: 9 });
    expect(screen.getByRole("status").textContent).toContain("can't be read");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(pm.of("focus.panel.set")).toEqual([]);
  });

  it("is about to take the page down, it waits for the last change", async () => {
    const pm = await open();
    let store = (): void => undefined;
    pm.answer("storage.set", () => new Promise((done) => (store = () => done({ revision: 2 }))));
    await press(pm, "Remove: First kept");
    pm.emit("lifecycle.suspend", { reason: "tab" });
    await pm.quiet();
    expect(pm.pm.stats.flushes).toBe(0);
    await act(async () => {
      store();
      await pm.quiet();
    });
    expect(pm.pm.stats.flushes).toBe(1);
  });

  it("isn't there, the page says so", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const start = (error: Error) =>
      boot({ doc: document, win: window, connect: () => Promise.reject(error) });
    expect(await start(new HostError("not-framed", "No PM."))).toBeNull();
    expect(document.body.textContent).toBe(NOT_FRAMED);
    expect(await start(new HostError("no-port", "Late."))).toBeNull();
    expect(document.body.textContent).toBe(NO_ANSWER);
  });
});
