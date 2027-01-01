// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, it, expect } from "vitest";
import {
  besideRect,
  boardExtent,
  CELL,
  clampRect,
  fileInto,
  FOLDER_MIN,
  folderAtPointer,
  isFileable,
  minSize,
  placeAt,
  rectContains,
  rectsOverlap,
  reflowToWidth,
  resolveDrop,
  BOARD_EDGE,
  spaceOf,
  stepRect,
} from "./grid";
import type { Rect, Widget } from "./types";

// Deterministic id stub so resolveDrop's new-folder id is assertable.
const stubId = () => "F";

const note = (id: string, rect: Rect, extra: Partial<Widget> = {}): Widget => ({
  id,
  kind: "note",
  rect,
  ...extra,
});
const folder = (id: string, rect: Rect, children: Widget[]): Widget => ({
  id,
  kind: "folder",
  rect,
  children,
});

describe("clampRect — per-kind minimum size", () => {
  it("floors notes/timelines at 4×3 (default min)", () => {
    expect(clampRect({ x: 0, y: 0, w: 1, h: 1 }, 44, 28)).toMatchObject({ w: 4, h: 3 });
  });

  it("lets a folder tile stay 3×3 when the folder min is passed", () => {
    const r = clampRect({ x: 5, y: 5, w: 3, h: 3 }, 44, 28, FOLDER_MIN);
    expect(r).toEqual({ x: 5, y: 5, w: 3, h: 3 });
  });

  it("minSize picks the folder floor by kind", () => {
    expect(minSize("folder")).toEqual({ w: 3, h: 3 });
    expect(minSize("note")).toEqual({ w: 4, h: 3 });
  });
});

describe("reflowToWidth — fixed-width board wraps overflow to new rows", () => {
  it("leaves widgets that already fit the width exactly where they are", () => {
    const ws = [note("a", { x: 0, y: 0, w: 4, h: 3 }), note("b", { x: 4, y: 0, w: 4, h: 3 })];
    expect(reflowToWidth(ws, 10, 20)).toEqual(ws);
  });

  it("leaves a widget sitting FLUSH with the right edge alone", () => {
    const ws = [note("a", { x: 6, y: 0, w: 4, h: 3 })];
    expect(reflowToWidth(ws, 10, 20)).toEqual(ws);
  });

  it("slides a partly-overhanging widget left instead of teleporting it", () => {
    // The measured board width comes from a scroller's clientWidth, which EXCLUDES a vertical
    // scrollbar — so a tab switch that adds or removes one can report a width a cell different.
    // This used to send a card the user had deliberately placed at the right edge off to the first
    // free slot near the top-left. Sliding keeps the placement and the size.
    const out = reflowToWidth(
      [note("a", { x: 0, y: 0, w: 4, h: 3 }), note("b", { x: 8, y: 0, w: 4, h: 3 })],
      10,
      20,
    );
    expect(out[0].rect).toEqual({ x: 0, y: 0, w: 4, h: 3 }); // fitter untouched
    expect(out[1].rect).toEqual({ x: 6, y: 0, w: 4, h: 3 }); // slid flush, NOT re-slotted
  });

  it("slides even when that overlaps a neighbour — this board allows overlap", () => {
    const out = reflowToWidth(
      [note("a", { x: 4, y: 0, w: 4, h: 3 }), note("b", { x: 7, y: 0, w: 4, h: 3 })],
      9,
      20,
    );
    expect(out[1].rect).toEqual({ x: 5, y: 0, w: 4, h: 3 });
  });

  it("still wraps a widget whose LEFT edge is off-screen — that one is genuinely lost", () => {
    const out = reflowToWidth([note("a", { x: 30, y: 0, w: 4, h: 3 })], 10, 20);
    expect(out[0].rect).toEqual({ x: 0, y: 0, w: 4, h: 3 });
  });

  it("still re-slots a widget wider than the whole board", () => {
    const out = reflowToWidth([note("a", { x: 2, y: 0, w: 20, h: 3 })], 10, 20);
    expect(out[0].rect).toEqual({ x: 0, y: 0, w: 10, h: 3 });
  });

  it("wraps an overflowing widget onto a new row when the first row is full", () => {
    const out = reflowToWidth(
      [
        note("a", { x: 0, y: 0, w: 4, h: 3 }),
        note("b", { x: 4, y: 0, w: 4, h: 3 }),
        note("c", { x: 10, y: 0, w: 4, h: 3 }), // overhangs width 8 → must wrap down
      ],
      8,
      20,
    );
    expect(out[2].rect).toEqual({ x: 0, y: 3, w: 4, h: 3 });
  });
});

describe("rectContains — a cell point inside a rect", () => {
  const r: Rect = { x: 4, y: 4, w: 3, h: 3 };

  it("contains its own origin", () => {
    expect(rectContains(r, { x: 4, y: 4 })).toBe(true);
  });

  it("contains an interior cell", () => {
    expect(rectContains(r, { x: 5, y: 6 })).toBe(true);
  });

  it("is half-open: the far edge belongs to the neighbour", () => {
    expect(rectContains(r, { x: 6, y: 6 })).toBe(true); // last cell inside
    expect(rectContains(r, { x: 7, y: 6 })).toBe(false); // x + w
    expect(rectContains(r, { x: 6, y: 7 })).toBe(false); // y + h
  });

  it("excludes cells before the origin", () => {
    expect(rectContains(r, { x: 3, y: 4 })).toBe(false);
    expect(rectContains(r, { x: 4, y: 3 })).toBe(false);
  });
});

describe("folderAtPointer — the pointer decides, not the dragged rect", () => {
  const size: Rect = { x: 0, y: 0, w: 7, h: 5 };

  it("finds the folder the pointer is inside", () => {
    const f = folder("f", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    const ws = [f, note("c", size)];
    expect(folderAtPointer(ws, "c", { x: 5, y: 5 })?.id).toBe("f");
  });

  it("finds nothing when the pointer is outside every folder", () => {
    const f = folder("f", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    expect(folderAtPointer([f, note("c", size)], "c", { x: 20, y: 20 })).toBeUndefined();
  });

  it("finds nothing without a pointer — an unknown pointer must never file", () => {
    const f = folder("f", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    expect(folderAtPointer([f, note("c", size)], "c", null)).toBeUndefined();
  });

  it("never targets a folder for a moving FOLDER — folders don't nest", () => {
    const target = folder("t", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    const moved = folder("m", { x: 4, y: 4, w: 3, h: 3 }, [note("b", size)]);
    expect(folderAtPointer([target, moved], "m", { x: 5, y: 5 })).toBeUndefined();
  });

  it("ignores notes and timelines under the pointer", () => {
    const ws = [note("a", { x: 4, y: 4, w: 7, h: 5 }), note("c", { x: 20, y: 0, w: 7, h: 5 })];
    expect(folderAtPointer(ws, "c", { x: 5, y: 5 })).toBeUndefined();
  });

  it("never targets a folder for a moving TASK LIST — it isn't fileable", () => {
    // A build from before task lists dropped a whole folder over one child it didn't know, so a task
    // list stays on the board: an older build can then lose at most that card, never the notes.
    const f = folder("f", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    const list = note("t", { x: 20, y: 0, w: 9, h: 8 }, { kind: "tasklist" });
    expect(folderAtPointer([f, list], "t", { x: 5, y: 5 })).toBeUndefined();
    expect(isFileable("tasklist")).toBe(false);
    expect(isFileable("folder")).toBe(false);
    expect(isFileable("note")).toBe(true);
    expect(isFileable("timeline")).toBe(true);
  });

  it("picks the TOP-most folder when two stack (array order is paint order)", () => {
    const under = folder("under", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    const over = folder("over", { x: 4, y: 4, w: 3, h: 3 }, [note("b", size)]);
    // `over` is later in the array ⇒ painted on top ⇒ it is the one the user sees and aims at.
    expect(folderAtPointer([under, over, note("c", size)], "c", { x: 5, y: 5 })?.id).toBe("over");
  });
});

describe("resolveDrop — file / fold / move", () => {
  const size: Rect = { x: 4, y: 4, w: 7, h: 5 };

  it("plain-moves when nothing else is at the drop", () => {
    const widgets = [note("a", { x: 0, y: 0, w: 7, h: 5 }), note("b", { x: 20, y: 0, w: 7, h: 5 })];
    const out = resolveDrop(widgets, "a", size, 44, 28, stubId, null);
    expect(out.find((w) => w.id === "a")!.rect).toEqual(size);
    expect(out).toHaveLength(2);
  });

  it("returns the SAME array when the landing is unchanged (a click without a move)", () => {
    const widgets = [note("a", size), note("b", { x: 20, y: 0, w: 7, h: 5 })];
    expect(resolveDrop(widgets, "a", size, 44, 28, stubId, null)).toBe(widgets);
  });

  it("a click on a card drawn exactly on a same-size card folds nothing (it did not move)", () => {
    // The narrow frame's reflow can draw a card exactly on another: a press and release on its
    // header is a click, not the "stack them to fold" gesture.
    const widgets = [note("a", size), note("b", { ...size })];
    expect(resolveDrop(widgets, "b", { ...size }, 44, 28, stubId, { x: 5, y: 4 })).toBe(widgets);
    expect(resolveDrop(widgets, "a", { ...size }, 44, 28, stubId, null)).toBe(widgets);
  });

  it("a click on a card lying over a folder files nothing, with the pointer over the folder", () => {
    const f = folder("f", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    const c = note("c", { x: 3, y: 4, w: 7, h: 5 });
    const widgets = [f, c];
    expect(resolveDrop(widgets, "c", { ...c.rect }, 44, 28, stubId, { x: 5, y: 4 })).toBe(widgets);
  });

  it("a drop at the same corner but another size is not a click: it still folds with its twin", () => {
    // "Did not move" means the whole rect is unchanged. A card whose corner stays but whose size
    // differs from what the drop says is a real drop, and meeting a twin there folds the two.
    const widgets = [note("a", size), note("b", { x: 4, y: 4, w: 4, h: 3 })];
    const out = resolveDrop(widgets, "b", size, 44, 28, stubId, null);
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe("folder");
    expect(out[0].children?.map((c) => c.id).sort()).toEqual(["a", "b"]);
  });

  it("folds two identically-placed widgets into a new 3×3 folder", () => {
    const widgets = [note("a", size), note("b", { x: 0, y: 0, w: 7, h: 5 })];
    const out = resolveDrop(widgets, "b", size, 44, 28, stubId, null); // drop b exactly onto a
    expect(out).toHaveLength(1);
    const f = out[0];
    expect(f.kind).toBe("folder");
    expect(f.id).toBe("F");
    expect(f.rect).toMatchObject({ x: 4, y: 4, w: 3, h: 3 });
    expect(f.children?.map((c) => c.id).sort()).toEqual(["a", "b"]);
  });

  it("files a widget into the folder under the POINTER", () => {
    const f = folder("f", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size), note("b", size)]);
    const widgets = [f, note("c", { x: 0, y: 0, w: 7, h: 5 })];
    const out = resolveDrop(widgets, "c", { x: 4, y: 4, w: 7, h: 5 }, 44, 28, stubId, {
      x: 5,
      y: 5,
    });
    expect(out).toHaveLength(1);
    expect(out[0].children?.map((c) => c.id)).toEqual(["a", "b", "c"]);
  });

  it("lays a filed card out clear of its new siblings, at its exact size", () => {
    // A child's rect is its spot on the folder's own board, so filing has to choose one: the card's
    // board rect means nothing in there. Size must survive untouched — that's the folder board's job.
    const f = folder("f", { x: 4, y: 4, w: 3, h: 3 }, [note("a", { x: 0, y: 0, w: 7, h: 5 })]);
    const widgets = [f, note("c", { x: 30, y: 20, w: 9, h: 8 })];
    const out = resolveDrop(widgets, "c", { x: 4, y: 4, w: 9, h: 8 }, 44, 28, stubId, {
      x: 5,
      y: 5,
    });
    const kids = out[0].children!;
    expect(kids.map((c) => c.id)).toEqual(["a", "c"]);
    expect(kids[0].rect).toEqual({ x: 0, y: 0, w: 7, h: 5 }); // sibling untouched
    expect(kids[1].rect).toMatchObject({ w: 9, h: 8 }); // size preserved exactly
    expect(rectsOverlap(kids[0].rect, kids[1].rect)).toBe(false); // and it doesn't sit on top of it
  });

  it("never files or folds a task list — pointer over a folder, or exact twins, it just moves", () => {
    const f = folder("f", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    const list = note("t", { x: 20, y: 0, w: 9, h: 8 }, { kind: "tasklist" });
    const filed = resolveDrop([f, list], "t", { x: 4, y: 4, w: 9, h: 8 }, 44, 28, stubId, {
      x: 5,
      y: 5,
    });
    expect(filed.map((w) => w.id)).toEqual(["f", "t"]);
    expect(filed[0].children?.map((c) => c.id)).toEqual(["a"]);
    expect(filed[1].rect).toEqual({ x: 4, y: 4, w: 9, h: 8 });

    // Exact-rect twins fold only when BOTH are fileable: a note dropped on a task list, or a task
    // list on a note, is a plain move.
    const twinRect: Rect = { x: 4, y: 4, w: 9, h: 8 };
    const n = note("n", { x: 0, y: 0, w: 9, h: 8 });
    const onList = resolveDrop(
      [note("t", twinRect, { kind: "tasklist" }), n],
      "n",
      twinRect,
      44,
      28,
      stubId,
      null,
    );
    expect(onList.every((w) => w.kind !== "folder")).toBe(true);
    const onNote = resolveDrop(
      [note("n", twinRect), note("t", { x: 0, y: 0, w: 9, h: 8 }, { kind: "tasklist" })],
      "t",
      twinRect,
      44,
      28,
      stubId,
      null,
    );
    expect(onNote.every((w) => w.kind !== "folder")).toBe(true);
    expect(onNote).toHaveLength(2);
  });

  it("lays BOTH twins out when folding, so one isn't hidden under the other", () => {
    // The fold gesture is "drop one card exactly on another", so the two share a rect by definition.
    // Keeping it would put them at the same spot on the folder's board — one invisible.
    const widgets = [note("a", size), note("b", { x: 0, y: 0, w: 7, h: 5 })];
    const out = resolveDrop(widgets, "b", size, 44, 28, stubId, null);
    const kids = out[0].children!;
    expect(kids).toHaveLength(2);
    expect(kids[0].rect).toMatchObject({ w: 7, h: 5 });
    expect(kids[1].rect).toMatchObject({ w: 7, h: 5 });
    expect(rectsOverlap(kids[0].rect, kids[1].rect)).toBe(false);
  });

  it("does NOT file when the rect merely OVERLAPS the folder and the pointer is elsewhere", () => {
    // The old rule filed on any overlap, so a big note grazing a folder was swallowed by it.
    const f = folder("f", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size), note("b", size)]);
    const drop: Rect = { x: 6, y: 4, w: 7, h: 5 }; // overlaps the folder's last column
    const widgets = [f, note("c", { x: 0, y: 0, w: 7, h: 5 })];
    const out = resolveDrop(widgets, "c", drop, 44, 28, stubId, { x: 11, y: 6 }); // pointer clear of it
    expect(out).toHaveLength(2);
    expect(out.find((w) => w.id === "f")!.children?.map((c) => c.id)).toEqual(["a", "b"]);
    expect(out.find((w) => w.id === "c")!.rect).toEqual(drop);
  });

  it("stacks folder-onto-folder instead of merging (no nesting, no notes moved)", () => {
    const target = folder("t", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    const moved = folder("m", { x: 20, y: 4, w: 3, h: 3 }, [note("b", size), note("c", size)]);
    const out = resolveDrop([target, moved], "m", { x: 4, y: 5, w: 3, h: 3 }, 44, 28, stubId, {
      x: 5,
      y: 5,
    });
    expect(out).toHaveLength(2); // both folders survive
    expect(out.find((w) => w.id === "t")!.children?.map((c) => c.id)).toEqual(["a"]);
    expect(out.find((w) => w.id === "m")!.children?.map((c) => c.id)).toEqual(["b", "c"]);
    expect(out.find((w) => w.id === "m")!.rect).toEqual({ x: 4, y: 5, w: 3, h: 3 });
  });

  it("nudges a folder dropped EXACTLY on another so the one underneath stays reachable", () => {
    const target = folder("t", { x: 4, y: 4, w: 3, h: 3 }, [note("a", size)]);
    const moved = folder("m", { x: 20, y: 4, w: 3, h: 3 }, [note("b", size)]);
    const out = resolveDrop([target, moved], "m", { x: 4, y: 4, w: 3, h: 3 }, 44, 28, stubId, {
      x: 5,
      y: 5,
    });
    expect(out).toHaveLength(2);
    expect(out.find((w) => w.id === "t")!.rect).toEqual({ x: 4, y: 4, w: 3, h: 3 });
    expect(out.find((w) => w.id === "m")!.rect).toEqual({ x: 5, y: 5, w: 3, h: 3 });
  });

  it("never folds a NOTE with a same-rect folder into a new folder", () => {
    // Folders are resizable, so a folder and a note can share a rect exactly. Folding them would
    // destroy the folder shell and swallow its notes — the twin rule is for loose cards only.
    const f = folder("f", size, [note("a", { x: 0, y: 0, w: 7, h: 5 })]);
    const widgets = [f, note("b", { x: 0, y: 0, w: 7, h: 5 })];
    const out = resolveDrop(widgets, "b", size, 44, 28, stubId, null); // pointer not over it
    expect(out).toHaveLength(2);
    expect(out.find((w) => w.id === "f")!.children?.map((c) => c.id)).toEqual(["a"]);
    expect(out.find((w) => w.id === "b")!.rect).toEqual(size);
  });

  it("never folds a moving FOLDER with a same-rect note", () => {
    const widgets = [note("a", size), folder("m", { x: 20, y: 0, w: 7, h: 5 }, [note("b", size)])];
    const out = resolveDrop(widgets, "m", size, 44, 28, stubId, null);
    expect(out).toHaveLength(2);
    expect(out.find((w) => w.id === "m")!.kind).toBe("folder");
    expect(out.find((w) => w.id === "m")!.rect).toEqual(size);
  });

  it("returns the list unchanged when the moving id is absent", () => {
    const widgets = [note("a", size)];
    expect(resolveDrop(widgets, "ghost", size, 44, 28, stubId, null)).toBe(widgets);
  });
});

describe("the space a board has, and its extent", () => {
  // 1000×600 px: 41 columns and 24 rows, 16 and 24 px over.
  const space = spaceOf(1000, 600);

  it("counts the whole cells inside the board's line", () => {
    expect(space).toEqual({ cols: 41, rows: 24 });
    expect(spaceOf(41 * CELL + BOARD_EDGE, 24 * CELL + BOARD_EDGE)).toEqual({ cols: 41, rows: 24 });
    expect(spaceOf(41 * CELL, 24 * CELL)).toEqual({ cols: 40, rows: 23 });
    // Never below one cell.
    expect(spaceOf(0, 0)).toEqual({ cols: 1, rows: 1 });
  });

  it("is the space while the widgets fit, up to its last row and column", () => {
    expect(boardExtent(space, [])).toEqual(space);
    expect(boardExtent(space, [note("a", { x: 37, y: 21, w: 4, h: 3 })])).toEqual(space);
  });

  it("grows to the widgets, each way on its own, and comes back", () => {
    expect(boardExtent(space, [note("a", { x: 0, y: 22, w: 4, h: 4 })])).toEqual({
      cols: 41,
      rows: 26,
    });
    expect(boardExtent(space, [note("a", { x: 39, y: 0, w: 4, h: 3 })])).toEqual({
      cols: 43,
      rows: 24,
    });
    expect(boardExtent(space, [note("a", { x: 0, y: 18, w: 4, h: 4 })])).toEqual(space);
  });

  it("never asks for more than the room, in any window, so an empty board can't scroll", () => {
    for (let width = 400; width < 1500; width += 7) {
      for (let height = 300; height < 1100; height += 11) {
        const { cols, rows } = boardExtent(spaceOf(width, height), []);
        expect(cols * CELL + BOARD_EDGE).toBeLessThanOrEqual(width);
        expect(rows * CELL + BOARD_EDGE).toBeLessThanOrEqual(height);
      }
    }
  });
});

describe("placeAt (a new card where the right-click menu opened)", () => {
  const board = [note("a", { x: 0, y: 0, w: 7, h: 5 })];
  it("puts it at the spot when that's clear", () => {
    expect(placeAt(board, 7, 5, 40, 20, { x: 10, y: 3 })).toEqual({ x: 10, y: 3, w: 7, h: 5 });
  });
  it("pulls it left to fit the board's width", () => {
    expect(placeAt(board, 7, 5, 40, 20, { x: 38, y: 8 })).toEqual({ x: 33, y: 8, w: 7, h: 5 });
  });
  it("takes the first free slot when the spot overlaps a card, or when there's no spot", () => {
    expect(placeAt(board, 7, 5, 40, 20, { x: 2, y: 2 })).toEqual({ x: 7, y: 0, w: 7, h: 5 });
    expect(placeAt(board, 7, 5, 40, 20)).toEqual({ x: 7, y: 0, w: 7, h: 5 });
  });
  it("may run past the bottom: the board grows to hold it", () => {
    expect(placeAt(board, 7, 5, 40, 20, { x: 0, y: 18 })).toEqual({ x: 0, y: 18, w: 7, h: 5 });
  });
});

describe("besideRect", () => {
  const a = note("a", { x: 0, y: 0, w: 7, h: 5 });
  it("goes right of the card, else under it, else nowhere", () => {
    expect(besideRect([a], a.rect, 7, 5, 40)).toEqual({ x: 7, y: 0, w: 7, h: 5 });
    expect(besideRect([a], a.rect, 7, 5, 10)).toEqual({ x: 0, y: 5, w: 7, h: 5 });
    const b = note("b", { x: 7, y: 0, w: 7, h: 5 });
    const c = note("c", { x: 0, y: 5, w: 7, h: 5 });
    expect(besideRect([a, b, c], a.rect, 7, 5, 40)).toBeNull();
  });
});

describe("the keyboard's steps and filing (#1197)", () => {
  const min = { w: 4, h: 3 };
  const at: Rect = { x: 2, y: 2, w: 7, h: 5 };

  it("moves or resizes by one square", () => {
    expect(stepRect(at, "left", 40, 20, min)).toEqual({ ...at, x: 1 });
    expect(stepRect(at, "right", 40, 20, min)).toEqual({ ...at, x: 3 });
    expect(stepRect(at, "up", 40, 20, min)).toEqual({ ...at, y: 1 });
    expect(stepRect(at, "down", 40, 20, min)).toEqual({ ...at, y: 3 });
    expect(stepRect(at, "wider", 40, 20, min)).toEqual({ ...at, w: 8 });
    expect(stepRect(at, "narrower", 40, 20, min)).toEqual({ ...at, w: 6 });
    expect(stepRect(at, "taller", 40, 20, min)).toEqual({ ...at, h: 6 });
    expect(stepRect(at, "shorter", 40, 20, min)).toEqual({ ...at, h: 4 });
  });

  it("hands back the same rect where a step has nowhere to go", () => {
    const corner: Rect = { x: 0, y: 0, ...min };
    for (const step of ["left", "up", "narrower", "shorter"] as const) {
      expect(stepRect(corner, step, 40, 20, min)).toBe(corner);
    }
    const far: Rect = { x: 36, y: 17, ...min };
    for (const step of ["right", "down", "wider", "taller"] as const) {
      expect(stepRect(far, step, 40, 20, min)).toBe(far);
    }
  });

  it("does not fold onto a twin when told not to", () => {
    const widgets = [note("a", { ...at, x: 1 }), note("b", at)];
    const out = resolveDrop(widgets, "a", at, 44, 28, stubId, null, { fold: false });
    expect(out.map((w) => w.id)).toEqual(["a", "b"]);
    expect(out[0].rect).toEqual(at);
  });

  it("files a card by name, clear of the cards already in the folder", () => {
    const inside = note("c", { x: 0, y: 0, w: 7, h: 5 });
    const widgets = [note("a", at), folder("f", { x: 20, y: 0, w: 3, h: 3 }, [inside])];
    const [filed] = fileInto(widgets, "a", "f", 44, 28);
    expect(filed.children!.map((c) => c.id)).toEqual(["c", "a"]);
    expect(rectsOverlap(filed.children![1].rect, inside.rect)).toBe(false);
  });

  it("files nothing that can't be filed", () => {
    const widgets = [
      folder("f", { x: 0, y: 0, w: 3, h: 3 }, []),
      folder("g", { x: 9, y: 0, w: 3, h: 3 }, []),
    ];
    expect(fileInto(widgets, "f", "g", 44, 28)).toBe(widgets);
    expect(fileInto(widgets, "gone", "g", 44, 28)).toBe(widgets);
  });
});
