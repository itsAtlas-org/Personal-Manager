// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The squares the Table button opens, as Docs and Word do: sweep across them, or use the arrow keys, to
// choose columns and rows. Forked from the Pinboard's NoteTablePicker, which is a mod's own file.

import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { say } from "../../kit/lib/words";

const COLS = 8;
const ROWS = 8;
const CELL_PX = 16;
const GAP_PX = 3;

const within = (n: number, most: number) => Math.min(most, Math.max(1, n));

export function TableSize({ onPick }: { onPick: (cols: number, rows: number) => void }) {
  const [size, setSize] = useState({ cols: 3, rows: 3 });
  const grid = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);

  // The arrow keys work straight away. The text keeps its selection meanwhile.
  useEffect(() => grid.current?.focus(), []);

  /** The square under the pointer. Past the edge it is still the last one. */
  function sizeAt(e: PointerEvent) {
    const box = grid.current!.getBoundingClientRect();
    const nth = (px: number, most: number) => within(Math.floor(px / (CELL_PX + GAP_PX)) + 1, most);
    return { cols: nth(e.clientX - box.left, COLS), rows: nth(e.clientY - box.top, ROWS) };
  }

  function onKeyDown(e: KeyboardEvent) {
    const move = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[
      e.key
    ];
    if (move) {
      setSize((s) => ({
        cols: within(s.cols + move[0], COLS),
        rows: within(s.rows + move[1], ROWS),
      }));
    } else if (e.key === "Enter" || e.key === " ") onPick(size.cols, size.rows);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div
        ref={grid}
        tabIndex={0}
        role="slider"
        aria-label={say("Table size, columns by rows")}
        aria-valuemin={1}
        aria-valuemax={COLS * ROWS}
        aria-valuenow={size.cols * size.rows}
        aria-valuetext={say("{cols} columns, {rows} rows", { cols: size.cols, rows: size.rows })}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => {
          pressed.current = true;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setSize(sizeAt(e));
        }}
        onPointerMove={(e) => setSize(sizeAt(e))}
        onPointerUp={(e) => {
          if (!pressed.current) return;
          pressed.current = false;
          const at = sizeAt(e);
          onPick(at.cols, at.rows);
        }}
        className="grid touch-none rounded-[var(--radius-sm)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        style={{ gridTemplateColumns: `repeat(${COLS}, ${CELL_PX}px)`, gap: GAP_PX }}
      >
        {Array.from({ length: COLS * ROWS }, (_, i) => {
          const on = i % COLS < size.cols && Math.floor(i / COLS) < size.rows;
          return (
            <span
              key={i}
              aria-hidden
              className={`block rounded-[2px] border ${
                on ? "border-[var(--accent)] bg-accent-soft" : "border-[var(--ink4)]"
              }`}
              style={{ width: CELL_PX, height: CELL_PX }}
            />
          );
        })}
      </div>
      <p className="font-num text-[0.6875rem] text-ink3" aria-hidden>
        {size.cols} × {size.rows}
      </p>
    </div>
  );
}
