// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The rows of a list that can be very long (every document, every person). Rows are put on the page
// a block at a time, as the scrolling comes near them; a block not reached yet is one empty element
// as tall as its rows would be, so the scrollbar is right from the start. A row once shown stays.
//
// `content-visibility: auto` does not do this: it spares the layout and painting of a row off screen,
// not building it, and on a table row it does nothing at all. 1,500 documents took over a
// second to open.
//
// There is no wrapper around a block, so a table's rows stay children of its body and a row keeps its
// place (and the focus in it) when another is added above. Where the browser can't say what is near
// (jsdom), every row is drawn.

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Key,
  type ReactNode,
} from "react";

/** Rows drawn or left out together. */
const BLOCK = 40;
/** The blocks drawn at once, before anything has been measured: more than a tall window holds. */
const AT_ONCE = 2;
/** How far outside the scroller a block is drawn already, in pixels. */
const REACH_PX = 1200;

const canObserve = () => typeof IntersectionObserver !== "undefined";

/** Whether a list this long has rows it may leave out, for what only such a list needs. */
export function leavesRowsOut(length: number): boolean {
  return canObserve() && length > BLOCK * AT_ONCE;
}

interface Props<T> {
  items: readonly T[];
  rowKey: (item: T) => Key;
  /** About how tall a row is, until the first ones have been measured. */
  rowPx: number;
  /** Places in `items` that must be drawn wherever the scrolling is: the open or highlighted row. */
  keep?: readonly number[];
  /** The empty element that stands for rows not drawn. It takes `ref` and the height. */
  gap: (ref: (el: HTMLElement | null) => void, height: number) => ReactNode;
  children: (item: T, index: number) => ReactNode;
}

export function LongRows<T>({ items, rowKey, rowPx, keep, gap, children }: Props<T>) {
  const [reached, setReached] = useState<ReadonlySet<number>>(() => new Set());
  const [height, setHeight] = useState(rowPx);
  const gaps = useRef(new Map<number, HTMLElement>());
  const refs = useRef(new Map<number, (el: HTMLElement | null) => void>());
  const observer = useRef<IntersectionObserver | null>(null);
  // What was under the gap being filled above the view, and where it stood.
  const held = useRef<Held | null>(null);

  const refFor = useCallback((block: number) => {
    let ref = refs.current.get(block);
    if (!ref) {
      ref = (el) => {
        const old = gaps.current.get(block);
        if (old) observer.current?.unobserve(old);
        if (el) {
          gaps.current.set(block, el);
          observer.current?.observe(el);
        } else gaps.current.delete(block);
      };
      refs.current.set(block, ref);
    }
    return ref;
  }, []);

  const total = items.length;
  const everything = !leavesRowsOut(total);
  const drawn = (block: number) =>
    everything ||
    block < AT_ONCE ||
    reached.has(block) ||
    !!keep?.some((index) => Math.floor(index / BLOCK) === block);

  useEffect(() => {
    if (everything) return;
    const first = gaps.current.values().next().value;
    if (!first) return;
    const root = scrollerOf(first);
    const seen = new IntersectionObserver(
      (entries) => {
        const near = entries.filter((e) => e.isIntersecting);
        if (near.length === 0) return;
        const blocks = near.flatMap((e) =>
          [...gaps.current].filter(([, el]) => el === e.target).map(([block]) => block),
        );
        held.current = root ? underTheGapsAbove(near, root) : null;
        setReached((was) => new Set([...was, ...blocks]));
      },
      { root, rootMargin: `${REACH_PX}px 0px` },
    );
    observer.current = seen;
    for (const el of gaps.current.values()) seen.observe(el);
    return () => {
      seen.disconnect();
      observer.current = null;
    };
  }, [everything]);

  // The gaps are as tall as the rows really are.
  useLayoutEffect(() => {
    if (everything) return;
    const measured = rowHeight(gaps.current.values().next().value);
    if (measured !== null) setHeight((was) => (Math.abs(was - measured) < 0.5 ? was : measured));
  }, [everything]);

  // Rows drawn above the view are seldom exactly as tall as their gap was. Chromium keeps what is
  // being read still by itself; WebKit doesn't.
  useLayoutEffect(() => {
    const was = held.current;
    held.current = null;
    if (!was || !was.el.isConnected || CSS.supports("overflow-anchor", "auto")) return;
    const moved = placeIn(was.root, was.el) - was.place;
    if (moved !== 0) was.root.scrollTop += moved;
  }, [reached]);

  const out: ReactNode[] = [];
  for (let block = 0; block * BLOCK < total; block++) {
    const from = block * BLOCK;
    const to = Math.min(from + BLOCK, total);
    if (drawn(block)) {
      for (let i = from; i < to; i++) {
        out.push(
          <Row key={rowKey(items[i])} item={items[i]} index={i} render={children as Render} />,
        );
      }
    } else {
      out.push(
        <Gap
          key={`gap:${block}`}
          attach={refFor(block)}
          height={(to - from) * height}
          render={gap}
        />,
      );
    }
  }
  return <>{out}</>;
}

interface Held {
  el: Element;
  root: Element;
  /** How far down the scrolled rows `el` was. */
  place: number;
}

type Render = (item: unknown, index: number) => ReactNode;

/** One row, left alone while only the blocks around it change. */
const Row = memo(function Row(props: { item: unknown; index: number; render: Render }) {
  return props.render(props.item, props.index);
});

function Gap(props: {
  attach: (el: HTMLElement | null) => void;
  height: number;
  render: Props<unknown>["gap"];
}) {
  return props.render(props.attach, props.height);
}

/** The nearest element around `el` that scrolls its rows, or null for the window. */
function scrollerOf(el: Element): Element | null {
  for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) {
      return at;
    }
  }
  return null;
}

/** How tall the rows just before a gap are, on average. */
function rowHeight(gap: Element | undefined): number | null {
  let first = gap?.previousElementSibling;
  if (!gap || !first) return null;
  let rows = 1;
  while (rows < BLOCK && first.previousElementSibling) {
    first = first.previousElementSibling;
    rows++;
  }
  const tall = gap.getBoundingClientRect().top - first.getBoundingClientRect().top;
  return tall > 0 ? tall / rows : null;
}

function placeIn(root: Element, el: Element): number {
  return el.getBoundingClientRect().top + root.scrollTop;
}

/** What comes right after the last gap that lies above the view, with where it stands now. */
function underTheGapsAbove(near: IntersectionObserverEntry[], root: Element): Held | null {
  const top = root.getBoundingClientRect().top;
  const above = near
    .filter((e) => e.boundingClientRect.bottom <= top)
    .sort((a, b) => b.boundingClientRect.bottom - a.boundingClientRect.bottom)[0];
  const el = above?.target.nextElementSibling;
  return el ? { el, root, place: placeIn(root, el) } : null;
}
