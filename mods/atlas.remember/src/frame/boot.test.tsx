// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page starts: it says why it can't when it can't, wears PM's theme from its first draw, and lets
// the store finish writing before it tells PM it may take the frame down. A frame has no `localStorage`
// (reading it throws), so none of this may depend on it.

import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError, type ModHost } from "../../../../src/kit/host";
import { connectPm } from "../lib/pm";
import { deck, point } from "../recall/testing";
import { writeDecks, type Shelved } from "../recall/stored";
import { memoryPm } from "../testing";
import { boot, NO_ANSWER, NOT_FRAMED, STARTING } from "./boot";

const THEME = { vars: { "--bg": "oklch(0.2 0 0)" }, mode: "light", system: "daybook" };
const storage = Object.getOwnPropertyDescriptor(window, "localStorage");

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("The operation is insecure.", "SecurityError");
    },
  });
});
const leave = () => act(() => void window.dispatchEvent(new Event("pagehide")));
afterEach(() => {
  leave();
  cleanup();
  connectPm(null);
  if (storage) Object.defineProperty(window, "localStorage", storage);
});

const connect = (answer: () => Promise<ModHost>) =>
  boot({ doc: document, win: window, connect: answer });

const SETS = [
  deck("a", [point("p1", "Mitosis", "One cell becomes two")], { title: "Biology test" }),
];

async function start(where: unknown = { on: "tab", line: null }) {
  const pm = await memoryPm({
    seed: { sets: writeDecks(SETS as Shelved[]) },
    answers: {
      "theme.get": THEME,
      "ui.where": where,
      "calendar.agenda": { events: [] },
      "focus.panel.set": { count: 1 },
    },
  });
  await act(async () => {
    await connect(async () => pm.host);
    await pm.quiet();
  });
  return pm;
}

describe("boot", () => {
  it("draws the page in PM's theme, with what is kept", async () => {
    await start();
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe("oklch(0.2 0 0)");
    expect(screen.getByText("Biology test")).toBeTruthy();
  });

  it("draws the quiz alone on Focus, beginning with the line that was pressed", async () => {
    await start({ on: "focus", line: "p1:back" });
    expect(screen.getByRole("heading").textContent).toBe("Mitosis");
    expect(document.querySelector("main")).toBeNull();
  });

  it("tells PM how tall it is on Focus, and not in its tab", async () => {
    let heard: () => void = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(hear: () => void) {
          heard = hear;
        }
        observe() {}
        disconnect() {}
      },
    );
    const tall = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockReturnValue({ height: 183.2 } as DOMRect);
    const pm = await start({ on: "focus", line: "p1:back" });
    const resize = vi.spyOn(pm.host, "resize");
    heard();
    expect(resize).toHaveBeenCalledWith(184);
    tall.mockRestore();
    vi.unstubAllGlobals();
  });

  it("draws the whole page when PM can't say where it is", async () => {
    await start({ on: "elsewhere" });
    expect(screen.getByText("Biology test")).toBeTruthy();
  });

  it("says it is starting until PM answers, then says why it can't start", async () => {
    let fail: (error: Error) => void = () => {};
    const pending = connect(() => new Promise((_, reject) => (fail = reject)));
    expect(document.body.textContent).toBe(STARTING);
    fail(new HostError("not-framed", "No PM."));
    expect(await pending).toBeNull();
    expect(document.body.textContent).toBe(NOT_FRAMED);

    expect(await connect(() => Promise.reject(new HostError("no-port", "Late.")))).toBeNull();
    expect(document.body.textContent).toBe(NO_ANSWER);
  });

  it("answers a suspend only once what is being stored has been tried", async () => {
    const pm = await start({ on: "focus", line: "p1:back" });
    act(() => screen.getByRole("button", { name: "Click to show the answer" }).click());
    let written = () => {};
    pm.answer("storage.set", () => new Promise((done) => (written = () => done({ revision: 2 }))));
    await act(async () => {
      screen.getByRole("button", { name: "Knew it" }).click();
      await pm.quiet();
    });
    pm.emit("lifecycle.suspend");
    await pm.quiet();
    expect(pm.pm.stats.flushes).toBe(0);
    await act(async () => {
      written();
      await pm.quiet();
    });
    expect(pm.pm.stats.flushes).toBe(1);
  });

  it("takes the page down when the frame goes", async () => {
    await start();
    leave();
    expect(document.querySelector("main")).toBeNull();
  });
});
