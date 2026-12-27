// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page starts: it says why it can't when it can't, wears PM's theme from its first draw, and goes
// when the frame does. A frame has no `localStorage` (reading it throws), so none of this may depend on
// it. What the page then does is in components/WorldMap.test.tsx.

import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostError, type ModHost } from "../../../../src/kit/host";
import { connectPm } from "../lib/pm";
import { fakeDrawing, memoryPm } from "../testing";
import { boot, NO_ANSWER, NOT_FRAMED, STARTING } from "./boot";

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
afterEach(() => {
  act(() => void window.dispatchEvent(new Event("pagehide")));
  cleanup();
  connectPm(null);
  if (storage) Object.defineProperty(window, "localStorage", storage);
});

const start = (connect: () => Promise<ModHost>, drawing = fakeDrawing()) =>
  boot({ doc: document, win: window, connect, startEngine: drawing.start });

describe("boot", () => {
  it("says it is starting until PM answers, then says why it can't start", async () => {
    let fail: (error: Error) => void = () => {};
    const pending = start(() => new Promise((_, reject) => (fail = reject)));
    expect(document.body.textContent).toBe(STARTING);
    fail(new HostError("not-framed", "No PM."));
    expect(await pending).toBeNull();
    expect(document.body.textContent).toBe(NOT_FRAMED);

    expect(await start(() => Promise.reject(new HostError("no-port", "Late.")))).toBeNull();
    expect(document.body.textContent).toBe(NO_ANSWER);
  });

  it("draws once in PM's theme, and takes the map down when the frame goes", async () => {
    const pm = await memoryPm({
      answers: { "theme.get": { vars: { "--bg": "oklch(0.2 0 0)" }, mode: "light" } },
    });
    const drawing = fakeDrawing();
    await act(async () => {
      const started = start(async () => pm.host, drawing);
      await pm.quiet();
      await started;
    });
    expect(document.querySelector("main")?.getAttribute("aria-label")).toBe("World Map");
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe("oklch(0.2 0 0)");
    expect(drawing.told).toEqual(["start"]);
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(drawing.told).toEqual(["start", "destroy"]);
    expect(document.querySelector("main")).toBeNull();
  });
});
