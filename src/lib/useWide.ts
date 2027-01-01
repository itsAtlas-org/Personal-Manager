// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a part of the page has room for two panes beside each other. Not a container query: an element that
// is one holds the dialogs inside it in its own box on older versions of WebKit, and a page's dialogs belong
// to the window (kit/ui/Modal.tsx).

import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** True while the element is at least `rem` wide, in the size of the text the person chose. */
export function useWide<T extends HTMLElement>(rem: number): [RefObject<T | null>, boolean] {
  const box = useRef<T>(null);
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const one = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      // No width at all: it isn't laid out.
      if (el.clientWidth > 0) setWide(el.clientWidth >= rem * one);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [rem]);
  return [box, wide];
}
