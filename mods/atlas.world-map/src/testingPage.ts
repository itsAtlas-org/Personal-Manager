// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole page, started as PM's frame starts it, over the stand-ins of testing.ts. Ships nowhere: only
// tests import it, and each of them needs jsdom.

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import type { FakeMapData } from "../../../src/kit/fakeMapData";
import type { ModEventName } from "../../../src/kit/host";
import { boot, type Running } from "./frame/boot";
import { connectPm } from "./lib/pm";
import { fakeDrawing, memoryPm, type Answers, type FakeDrawing, type MemoryPm } from "./testing";

let running: Running | null = null;

/** Take the page down, as after each test. */
export function closePage(): void {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  act(() => running?.root.unmount());
  running = null;
  cleanup();
  connectPm(null);
  // As in PM's frame, which has no storage: with a theme kept from an earlier test, the kit starts another way.
  localStorage.clear();
  delete document.documentElement.dataset.reducedMotion;
}

export interface Page {
  pm: MemoryPm;
  drawing: FakeDrawing;
  /** Do something, and wait until the page and PM are done with it. */
  doing(what: () => void): Promise<void>;
  /** Press the button, or turn the switch, with this name. */
  press(name: string, role?: "button" | "switch"): Promise<void>;
  /** PM tells the page something. */
  tell(name: ModEventName, payload?: unknown): Promise<void>;
}

export interface PageOptions {
  seed?: Record<string, unknown>;
  /** This computer can't draw the map. */
  broken?: boolean;
  /** The map opens as far away as it goes. */
  furthest?: boolean;
  /** The kit's stand-in for PM's map, which then answers every call about it. */
  map?: FakeMapData;
}

export async function openPage(
  answers: Answers = {},
  { seed, broken = false, furthest = false, map }: PageOptions = {},
): Promise<Page> {
  const root = document.createElement("div");
  root.id = "root";
  document.body.replaceChildren(root);
  const pm = await memoryPm({ answers, seed, map });
  const drawing = fakeDrawing();
  drawing.isBroken = broken;
  drawing.isFurthest = furthest;
  await act(async () => {
    const started = boot({
      doc: document,
      win: window,
      connect: async () => pm.host,
      startEngine: drawing.start,
    });
    await pm.quiet();
    running = await started;
  });
  const doing = (what: () => void) =>
    act(async () => {
      what();
      // Storage is written a moment later, on the page's own clock.
      await new Promise((done) => setTimeout(done, 5));
      await pm.quiet();
    });
  return {
    pm,
    drawing,
    doing,
    press: (name, role = "button") =>
      doing(() => fireEvent.click(screen.getByRole(role, { name }))),
    tell: (name, payload) => doing(() => pm.tell(name, { payload })),
  };
}
