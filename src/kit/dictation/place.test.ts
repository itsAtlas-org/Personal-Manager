// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { keepClear, spotFor } from "./place";

const SIZE = 24;
const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, right: left + width, bottom: top + height, width, height }) as DOMRect;
const within = (r: DOMRect, x: number, y: number) =>
  x >= r.left && x < r.right && y >= r.top && y < r.bottom;

/** A card with a text box that fills it, and what else lies on the card. */
function card(other: DOMRect | null) {
  document.body.innerHTML = '<div id="card"><textarea></textarea><i></i></div>';
  const [around, field, grip] = ["#card", "textarea", "i"].map((s) =>
    document.querySelector<HTMLElement>(s)!,
  );
  const at = new Map([
    [grip, other],
    [field, box(20, 20, 400, 300)],
    [around, box(20, 20, 400, 300)],
  ]);
  for (const [el, rect] of at) el.getBoundingClientRect = () => rect ?? box(0, 0, 0, 0);
  document.elementsFromPoint = (x, y) =>
    [...at].flatMap(([el, rect]) => (rect && within(rect, x, y) ? [el] : []));
  return field;
}

beforeEach(() => {
  vi.stubGlobal("innerWidth", 1000);
  vi.stubGlobal("innerHeight", 800);
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("is in the corner of a tall box", () => {
  expect(spotFor(card(null), SIZE, null)).toMatchObject({ left: 392, top: 292 });
});

it("leaves a grip in that corner alone", () => {
  expect(spotFor(card(box(406, 306, 14, 14)), SIZE, null)).toMatchObject({ left: 364, top: 292 });
});

it("goes beside a button that has the corner", () => {
  expect(spotFor(card(box(390, 290, 28, 28)), SIZE, null)).toMatchObject({ left: 364, top: 292 });
});

/** An editor of that width, as jsdom lays nothing out. */
function editor(width: number) {
  document.body.innerHTML = "<div></div>";
  const field = document.querySelector("div")!;
  Object.defineProperty(field, "isContentEditable", { value: true });
  Object.defineProperty(field, "clientWidth", { value: width });
  return field;
}

it("keeps the words of a small note clear of the button, and puts it back", () => {
  const field = editor(160);
  const back = keepClear(field, 32);
  expect(field.style.paddingRight).toBe("32px");
  back();
  expect(field.style.paddingRight).toBe("");
});

it("doesn't move the lines of a page of text", () => {
  const field = editor(900);
  keepClear(field, 32);
  expect(field.style.paddingRight).toBe("");
});
