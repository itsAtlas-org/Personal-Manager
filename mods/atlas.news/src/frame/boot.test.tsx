// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page starts: it says why it can't when it can't, wears PM's theme from its first draw, and lets
// the store finish writing before it tells PM it may take the frame down. The store is a stand-in: what
// the real one does has its own tests. A frame has no `localStorage` (reading it throws), so none of
// this may depend on it.

import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError, type ModHost } from "../../../../src/kit/host";
import { fakeStore, type FakeStore } from "../components/fakeStore";
import { connectPm } from "../lib/pm";
import { memoryPm } from "../testing";
import { boot, NO_ANSWER, NOT_FRAMED, STARTING, type Running } from "./boot";

let store: FakeStore;
vi.mock("../news/store", () => ({ createNewsStore: () => store }));

const THEME = { vars: { "--bg": "oklch(0.2 0 0)" }, mode: "light", system: "daybook" };

const storage = Object.getOwnPropertyDescriptor(window, "localStorage");
let running: Running | null = null;

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  store = fakeStore();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("The operation is insecure.", "SecurityError");
    },
  });
});
afterEach(() => {
  act(() => running?.root.unmount());
  running = null;
  cleanup();
  connectPm(null);
  if (storage) Object.defineProperty(window, "localStorage", storage);
});

const connect = (answer: () => Promise<ModHost>) =>
  boot({ doc: document, win: window, connect: answer });

async function start() {
  const pm = await memoryPm({ answers: { "theme.get": THEME } });
  await act(async () => {
    running = await connect(async () => pm.host);
    await pm.settle();
  });
  return pm;
}

const asked = () => store.asked.map(([name]) => name);

describe("boot", () => {
  it("draws the news in PM's theme and starts the store once", async () => {
    await start();
    expect(document.querySelector("main")?.getAttribute("aria-label")).toBe("Today");
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe("oklch(0.2 0 0)");
    expect(asked()).toEqual(["start"]);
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
    expect(asked()).toEqual([]);
  });

  it("answers a suspend only once what is being stored has been tried", async () => {
    const pm = await start();
    let written = () => {};
    store.idle = () => new Promise((done) => (written = done));
    pm.emit("lifecycle.suspend");
    await pm.settle();
    expect(pm.pm.stats.flushes).toBe(0);
    written();
    await pm.settle();
    expect(pm.pm.stats.flushes).toBe(1);
  });

  it("stops the store and takes the page down when the frame goes", async () => {
    await start();
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(asked()).toEqual(["start", "stop"]);
    expect(document.querySelector("main")).toBeNull();
  });
});
