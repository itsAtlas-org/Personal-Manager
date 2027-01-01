// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page and the manifest agree: the calls the source names are the ones a run through the whole page
// makes, each covered by a permission the manifest asks for and none asked for that nothing uses.

import { act, fireEvent, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import tableRs from "../../../src-tauri/src/mods/api/table.rs?raw";
import { HEALTH_CALL } from "../../../src/kit/healthData";
import { TRIP_CALL } from "../../../src/kit/tripData";
import manifest from "../manifest.json";
import { boot } from "./frame/boot";
import { connectPm } from "./lib/pm";
import { ANSWER } from "./health/testing";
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
      !/\.test\.tsx?$/.test(path) && path !== "./testing.ts" && path !== "./health/testing.ts",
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
const named = [...calls.keys()].filter((name) => CODE.includes(`"${name}"`)).sort();

let run: MemoryPm;
beforeAll(async () => {
  document.body.innerHTML = '<div id="root"></div>';
  run = await memoryPm({
    seed: { settings: { as: "table" } },
    answers: {
      "theme.get": { vars: {}, mode: "dark" },
      "health.read": ANSWER,
      "trips.read": { left: [] },
    },
  });
  await act(async () => {
    await boot({ doc: document, win: window, connect: async () => run.host });
    await run.quiet();
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    await run.quiet();
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("switch", { name: "Show my trips" }));
    await run.quiet();
  });
  act(() => void window.dispatchEvent(new Event("pagehide")));
  connectPm(null);
});

describe("what the page does is covered by what the manifest asks for", () => {
  it("the calls the source names are the calls a run makes, and these", () => {
    const shared = [HEALTH_CALL.read, TRIP_CALL.read];
    const all = [...shared, "storage.get", "storage.set", "theme.get"].sort();
    expect(run.methods().sort()).toEqual(all);
    expect([...new Set([...named, ...shared])].sort()).toEqual(all);
    expect(manifest.answersSuspend).toBe(CODE.includes('"lifecycle.suspend"'));
  });

  it("every permission they need is declared, and none that nothing uses", () => {
    const needed = new Set(["ui.tab", ...run.methods().map((name) => calls.get(name) ?? "")]);
    // Any mod may read the theme: its row stands under the tab's own permission or `storage`.
    expect(manifest.permissions.map((p) => p.id).sort()).toEqual([...needed].sort());
  });

  it("adds a tab and help and nothing else, and keeps how it is looked at alone", () => {
    expect(Object.keys(manifest.contributions).sort()).toEqual(["help", "nav.tab"]);
    expect(manifest.data.keys).toEqual([{ key: "settings", class: "content" }]);
    const value = { span: "month", as: "table", movement: "steps", body: "resting_heart_rate" };
    expect(run.of("storage.set").map((c) => c.args)).toEqual(
      [false, true].map((trips) =>
        expect.objectContaining({ key: "settings", value: { ...value, trips } }),
      ),
    );
  });

  it("has help for every part of the page that points at one, and no other", () => {
    const anchors = Array.from(CODE.matchAll(/(?:data-)?help="([^"]*)"/g)).map((m) => m[1]);
    expect(manifest.contributions.help.map((h) => h.id).sort()).toEqual(
      [...new Set(anchors)].sort(),
    );
  });
});
