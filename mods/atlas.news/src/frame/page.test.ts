// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole page at work: the real store and screens over a fake PM, from the first choice to the next
// time News is opened. The other tests hold each part to its contract; this one holds the parts to each
// other.

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { button, headlines, sections } from "../components/testRender";
import { connectPm } from "../lib/pm";
import { feedsOfThree, memoryPm, type MemoryPm } from "../testing";
import { boot } from "./boot";

const ANSWERS = {
  "theme.get": { vars: {}, mode: "dark" },
  "net.fetch": feedsOfThree,
  "ai.complete": { text: "- The bridges are open. [1, 2]", truncated: false, model: "a/model" },
};

const leave = () => act(() => void window.dispatchEvent(new Event("pagehide")));

/** News opened over a PM that holds `seed`. */
async function open(seed: Record<string, unknown> = {}): Promise<MemoryPm> {
  document.body.innerHTML = '<div id="root"></div>';
  const pm = await memoryPm({ seed, answers: ANSWERS });
  await act(async () => {
    await boot({ doc: document, win: window, connect: async () => pm.host });
    await pm.quiet();
  });
  return pm;
}

/** Press a button and let everything it starts finish. */
const press = (pm: MemoryPm, name: string | RegExp) =>
  act(async () => {
    fireEvent.click(button(name));
    await pm.quiet();
  });

afterEach(() => {
  leave();
  cleanup();
  connectPm(null);
});

describe("the page", () => {
  it("goes from the first choice to stories, a briefing and a saved story, and has them the next time", async () => {
    const pm = await open();
    expect(pm.of("net.fetch")).toEqual([]);
    for (const name of ["India", "Tech", "AI"]) {
      fireEvent.click(screen.getByRole("switch", { name }));
    }
    fireEvent.click(screen.getByRole("switch", { name: "AI briefings" }));
    await press(pm, "Start reading");
    expect(sections()).toEqual(["Today's briefing", "World", "UK"]);
    expect(headlines()).toHaveLength(6);

    await press(pm, "Write today's briefing");
    expect(screen.getByText("The bridges are open.")).toBeTruthy();
    const title = headlines()[0];
    await press(pm, `Save: ${title}`);

    // The next time: nothing is due, so all of it comes from what was kept.
    leave();
    const again = await open(
      Object.fromEntries([...pm.storage].map(([key, { value }]) => [key, value])),
    );
    expect(headlines()).toHaveLength(6);
    expect(screen.getByText("The bridges are open.")).toBeTruthy();
    expect(again.of("net.fetch")).toEqual([]);
    expect(again.of("ai.complete")).toEqual([]);
    await press(again, "Saved");
    expect(headlines()).toEqual([title]);
  });

  it("tells PM to go ahead only once the last thing the person did is stored", async () => {
    const pm = await open();
    await press(pm, "Start reading");
    let store = (): void => undefined;
    pm.answer("storage.set", () => new Promise((done) => (store = () => done({ revision: 1 }))));
    await press(pm, `Save: ${headlines()[0]}`);
    pm.emit("lifecycle.suspend", { reason: "tab" });
    await pm.quiet();
    expect(pm.pm.stats.flushes).toBe(0);
    store();
    await pm.quiet();
    expect(pm.pm.stats.flushes).toBe(1);
  });
});
