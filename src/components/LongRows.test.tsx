// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LongRows, leavesRowsOut } from "./LongRows";

/** Stands in for the browser's own: jsdom has none. `reach` says the scrolling came near an element. */
class Near {
  static last: Near;
  seen = new Set<Element>();
  constructor(readonly tell: (entries: unknown[]) => void) {
    Near.last = this;
  }
  observe = (el: Element) => void this.seen.add(el);
  unobserve = (el: Element) => void this.seen.delete(el);
  disconnect = () => this.seen.clear();
  reach(el: Element) {
    const boundingClientRect = el.getBoundingClientRect();
    act(() => this.tell([{ target: el, isIntersecting: true, boundingClientRect }]));
  }
}

const items = (n: number) => Array.from({ length: n }, (_, i) => i);
const List = ({ n, keep, drew }: { n: number; keep?: number[]; drew?: (i: number) => void }) => (
  <ul>
    <LongRows
      items={items(n)}
      rowKey={(i) => i}
      rowPx={10}
      keep={keep}
      gap={(ref, height) => <li ref={ref} data-gap="" style={{ height }} />}
    >
      {(i) => {
        drew?.(i);
        return <li data-row={i}>{i}</li>;
      }}
    </LongRows>
  </ul>
);
const rows = () => [...document.querySelectorAll("[data-row]")].map((el) => Number(el.textContent));
const gaps = () => [...document.querySelectorAll<HTMLElement>("[data-gap]")];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("draws every row where the browser can't say what is near", () => {
  render(<List n={500} />);
  expect(rows()).toHaveLength(500);
  expect(leavesRowsOut(500)).toBe(false);
});

describe("in a browser", () => {
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", Near);
    vi.stubGlobal("CSS", { supports: () => true });
  });

  it("draws a short list whole, with no gap", () => {
    render(<List n={80} />);
    expect([rows().length, gaps().length]).toEqual([80, 0]);
  });

  it("starts with the first rows, and a gap as tall as each block left out", () => {
    render(<List n={210} />);
    expect(rows()).toEqual(items(80));
    expect(gaps().map((g) => g.style.height)).toEqual(["400px", "400px", "400px", "100px"]);
    expect(leavesRowsOut(210)).toBe(true);
  });

  it("draws the block the scrolling comes to, in its place, and no other row again", () => {
    const drew = vi.fn();
    const { rerender } = render(<List n={210} drew={drew} />);
    drew.mockClear();
    Near.last.reach(gaps()[1]);
    expect(rows()).toEqual([...items(80), ...items(160).slice(120)]);
    expect(drew.mock.calls.map(([i]) => i)).toEqual(items(160).slice(120));
    // The rows stay in order in the page, the gap between them where it was.
    expect(gaps()[0].previousElementSibling?.textContent).toBe("79");
    expect(gaps()[0].nextElementSibling?.textContent).toBe("120");
    // Once drawn, they stay.
    rerender(<List n={211} drew={drew} />);
    expect(rows()).toHaveLength(120);
  });

  it("draws the rows it is told to keep, wherever the scrolling is", () => {
    render(<List n={210} keep={[205, -1]} />);
    expect(rows()).toEqual([...items(80), ...items(210).slice(200)]);
  });

  it("watches the gaps of a list that has grown long", () => {
    const { rerender } = render(<List n={20} />);
    rerender(<List n={300} />);
    expect([...Near.last.seen]).toEqual(gaps());
  });
});
