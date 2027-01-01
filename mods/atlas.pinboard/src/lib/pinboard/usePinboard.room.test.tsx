// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The wiring of the load reflow to the window's room (#1225): the hook hands `deriveDisplay` the space
// it was given, on the first load AND when it adopts PM's newer copy, so a card stored flush against
// the right edge of a wider window never sticks out past the board. `deriveDisplay`'s own
// rule (the reflow into that width) is held by grid.test.ts's reflowToWidth cases; this holds that both
// call sites pass it the space.

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { memoryPm, type MemoryPm } from "../../testing";
import { connectPm } from "../pm";
import { boardExtent, spaceOf } from "./grid";
import type { Rect } from "./types";
import { refreshBoard, usePinboard } from "./usePinboard";

// 39 columns and 23 rows, and a card that was flush right in a board of 40.
const space = spaceOf(940, 560);
const note = (id: string, rect: Rect) => ({ id, kind: "note", rect, title: id, text: "" });
const flush = note("a", { x: 36, y: 0, w: 4, h: 3 });
const low = note("b", { x: 0, y: 22, w: 4, h: 4 });
const high = note("b", { x: 0, y: 10, w: 4, h: 4 });
const board = (...widgets: unknown[]) => ({ version: 1, widgets });

let mem: MemoryPm;
afterEach(() => connectPm(null));

const settle = () => act(async () => void (await mem.settle()));
const open = async (seed: unknown) => {
  mem = await memoryPm({ seed: { board: seed } });
  const hook = renderHook(() => usePinboard(space));
  await settle();
  return hook;
};
const drawnRights = (widgets: readonly { rect: Rect }[]) =>
  Math.max(...widgets.map((w) => w.rect.x + w.rect.w));

describe("the load reflow is given the window's room", () => {
  it("on the first load: a card flush right is drawn inside the width the board has", async () => {
    const { result } = await open(board(flush, low));
    expect(result.current.load).toBe("ready");
    const widgets = result.current.board.widgets;
    expect(drawnRights(widgets)).toBeLessThanOrEqual(space.cols);
    expect(boardExtent(space, widgets).cols).toBe(space.cols);
  });

  it("on adopting PM's newer copy: the same", async () => {
    // Opens with nothing below the window.
    const { result } = await open(board(flush, high));
    expect(drawnRights(result.current.board.widgets)).toBeLessThanOrEqual(space.cols);
    // PM's copy changes underneath (cards now run below the window); the hook adopts it.
    mem.storage.set("board", { value: board(flush, low), revision: 2 });
    await act(async () => {
      const done = refreshBoard();
      await mem.settle();
      await done;
    });
    const widgets = result.current.board.widgets;
    expect(widgets.map((w) => w.id).sort()).toEqual(["a", "b"]);
    expect(widgets.find((w) => w.id === "b")!.rect).toEqual(low.rect);
    expect(drawnRights(widgets)).toBeLessThanOrEqual(space.cols);
    expect(boardExtent(space, widgets).cols).toBe(space.cols);
  });
});
