// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page, the catalogue and the manifest agree. The manifest is what the person is shown and what PM
// enforces: a call whose permission it lacks, or a feed whose host it doesn't list, is refused at run
// time, in the person's vault, long after every test here went green, and a key it does not declare is
// `content` whatever the page meant. So this reads the committed manifest and the Rust dispatch table
// (as text) and holds the page to both.
//
// Two lists have to be the same one: the calls the source names, and the calls the real page makes when
// a person goes through all of it. A call added to the source with no way to reach it fails here.

import { act, fireEvent, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import tableRs from "../../../src-tauri/src/mods/api/table.rs?raw";
import manifest from "../manifest.json";
import { button, headlines } from "./components/testRender";
import { listOf } from "./components/words";
import { boot } from "./frame/boot";
import { connectPm } from "./lib/pm";
import { SOURCES } from "./news/sources";
import { HOUR, type Source } from "./news/types";
import { feedsOfThree, memoryPm, type MemoryPm } from "./testing";

// ---- what Rust says -------------------------------------------------------------------------------

/** The dispatch table's rows (the part of the file before its tests), name to permission, for calls and
 *  events apart; null is an event any session hears. */
const tableBody = tableRs.slice(0, tableRs.indexOf("#[cfg(test)]"));
const callRows = new Map<string, string>(
  Array.from(
    tableBody.matchAll(/\b(?:call|family_call|experimental_call)\(\s*"([\w.]+)",\s*"([\w.]+)"/g),
  ).map((m) => [m[1], m[2]]),
);
const eventRows = new Map<string, string | null>(
  Array.from(tableBody.matchAll(/\bevent\(\s*"([\w.]+)",\s*(?:Some\("([\w.]+)"\)|None)/g)).map(
    (m) => [m[1], m[2] ?? null],
  ),
);

// ---- what the page's source names -----------------------------------------------------------------

const RAW = import.meta.glob("./**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Only tests import these. */
const STAND_INS = ["./testing.ts", "./components/fakeStore.ts", "./components/testRender.tsx"];

/** The page's own sources without their comment lines: prose that names a call is not a use of it. */
const CODE = Object.entries(RAW)
  .filter(([path]) => !/\.test\.tsx?$/.test(path) && !STAND_INS.includes(path))
  .map(([, text]) =>
    text
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n"),
  )
  .join("\n");

const named = (names: Iterable<string>): string[] =>
  [...names].filter((name) => CODE.includes(`"${name}"`)).sort();
const namedCalls = named(callRows.keys());
const namedEvents = named(eventRows.keys());

// ---- what the page does ---------------------------------------------------------------------------

/** Every call of a run through the whole page: every topic followed, a briefing written, a story saved
 *  and another opened, and News left while a second briefing was being written and opened again. */
let run: MemoryPm;

beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  run = await memoryPm({
    answers: {
      "theme.get": { vars: {}, mode: "dark" },
      "net.fetch": feedsOfThree,
      "ai.complete": { text: "- Something happened. [1]" },
      "ai.kept": { text: "- Something happened. [1]" },
      "focus.panel.set": { count: 6 },
      "shell.openLink": { opened: true },
    },
  });
  const open = () =>
    act(async () => {
      await boot({ doc: document, win: window, connect: async () => run.host });
      await run.quiet();
    });
  const leave = () => act(() => void window.dispatchEvent(new Event("pagehide")));
  await open();
  const press = (element: HTMLElement) =>
    act(async () => {
      fireEvent.click(element);
      await run.quiet();
    });
  await press(screen.getByRole("switch", { name: "AI briefings" }));
  await press(button("Start reading"));
  const title = headlines()[0] ?? "";
  await press(button(`Save: ${title}`));
  await press(screen.getByRole("link", { name: title }));
  await press(button("Write today's briefing"));
  run.answer("ai.complete", () => new Promise(() => undefined));
  await press(button("Write again"));
  leave();
  await open();
  leave();
  connectPm(null);
});

/** One argument of every call of `method`, each value once. */
const given = (method: string, name: string): string[] =>
  [...new Set(run.of(method).map((c) => (c.args as Record<string, string>)[name]))].sort();

// ---- the tests ------------------------------------------------------------------------------------

describe("what the page does is covered by what the manifest asks for", () => {
  const declared = manifest.permissions.map((p) => p.id);

  it("the calls the source names are the calls a run makes, and these eight", () => {
    expect(namedCalls).toEqual([
      "ai.complete",
      "ai.kept",
      "focus.panel.set",
      "net.fetch",
      "shell.openLink",
      "storage.get",
      "storage.set",
      "theme.get",
    ]);
    expect(run.methods().sort()).toEqual(namedCalls);
  });

  it("the events the source names are PM's word before it takes the page down, and a new theme", () => {
    expect(namedEvents).toEqual(["lifecycle.suspend", "theme.changed"]);
    // PM waits for the last save only when the manifest says that the page answers.
    expect(manifest.answersSuspend).toBe(true);
  });

  it("every permission they need is declared, and none that nothing uses", () => {
    const needed = new Set<string | null>([
      "ui.tab", // the tab itself, not a call
      ...namedCalls.map((name) => callRows.get(name) ?? null),
      ...namedEvents.map((name) => eventRows.get(name) ?? null),
    ]);
    needed.delete(null);
    expect([...declared].sort()).toEqual([...needed].sort());
  });

  it("adds a tab, a panel on Focus and help to PM, and nothing else", () => {
    expect(Object.keys(manifest.contributions).sort()).toEqual(["focus.panel", "help", "nav.tab"]);
  });
});

describe("the catalogue", () => {
  it("every feed is read from a host the manifest lists, and no host there is unused", () => {
    expect(given("net.fetch", "url")).toEqual(SOURCES.map((s) => s.feedUrl).sort());
    const hosts = new Set(SOURCES.map((s) => new URL(s.feedUrl).host));
    expect([...manifest.internetHosts].sort()).toEqual([...hosts].sort());
  });

  it("every feed and every page of terms is https", () => {
    for (const { id, feedUrl, terms } of SOURCES) {
      expect([new URL(feedUrl).protocol, new URL(terms.url).protocol], id).toEqual([
        "https:",
        "https:",
      ]);
    }
  });
});

describe("the storage keys", () => {
  const keys = manifest.data.keys;

  it("are the choices and the saved stories, which are kept, and what can be made again, which is not", () => {
    expect(Object.fromEntries(keys.map((k) => [k.key, k.class]))).toEqual({
      settings: "content",
      saved: "content",
      briefings: "cache",
      ...Object.fromEntries(SOURCES.map((s) => [`stories.${s.id}`, "cache"])),
    });
    for (const { key } of keys) expect(key).toMatch(/^[a-z][a-z0-9_.-]{0,63}$/);
  });

  it("are the ones the page reads and writes", () => {
    const names = keys.map((k) => k.key).sort();
    expect(given("storage.get", "key")).toEqual(names);
    expect(given("storage.set", "key")).toEqual(names);
  });
});

describe("the help", () => {
  const help = manifest.contributions.help;
  const body = (id: string) => help.find((h) => h.id === id)?.body ?? "";
  /** The sources as a sentence names them: TLDR's two newsletters are one publisher. */
  const publishers = (sources: readonly Source[]) =>
    listOf([...new Set(sources.map((s) => s.name.replace(/^TLDR .*/, "TLDR")))]);

  it("has an entry for every part of the page that points at one, and no other", () => {
    const anchors = Array.from(CODE.matchAll(/data-help="([^"]*)"/g)).map((m) => m[1]);
    expect(help.map((h) => h.id).sort()).toEqual([...new Set(anchors)].sort());
    // Every anchor is written out, so the line above has seen them all.
    expect(anchors).toHaveLength(CODE.split("data-help").length - 1);
  });

  it("names the sources a model is given, and the ones it never is, as the catalogue has them", () => {
    const given = publishers(SOURCES.filter((s) => s.briefings));
    const never = publishers(SOURCES.filter((s) => !s.briefings));
    expect(body("news-briefing")).toContain(`from ${given}, the sources whose licences allow it.`);
    expect(body("news-briefing")).toContain(`Stories from ${never} are never sent to it.`);
  });

  it("says how often each source is read, and how much of arXiv's list is kept", () => {
    const every = (hours: number) => publishers(SOURCES.filter((s) => s.freshFor === hours * HOUR));
    const text = body("news-refresh");
    expect(text).toContain(`every 2 hours for ${every(2)},`);
    expect(text).toContain(`every 6 hours for ${every(6)},`);
    expect(text).toContain("and every hour for the others.");
    expect(SOURCES.every((s) => [1, 2, 6].includes(s.freshFor / HOUR))).toBe(true);
    const papers = SOURCES.find((s) => s.kind === "paper")?.takeMost;
    expect(body("news-sources")).toContain(`the first ${papers} of each list`);
  });
});
