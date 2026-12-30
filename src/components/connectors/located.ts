// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the two boards (`AccountBoard`, `KindBoard`) share: noticing a link that lands on one of their
// tiles, and how long they wait for their blocks.

import { useEffect, useRef, useState, type RefObject } from "react";

/** How long a board waits for every block before it offers a new account. */
const PATIENCE_MS = 600;

/** A block that can't read its accounts never says any. Its silence mustn't keep the page empty. */
export function useWaited(): boolean {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, []);
  return waited;
}

/** Settings marks the element a link lands on (`pm-locate`): hear which one inside `root` it was. */
export function useLocated(root: RefObject<HTMLElement | null>, onLocated: (id: string) => void) {
  const latest = useRef(onLocated);
  useEffect(() => {
    latest.current = onLocated;
  });
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const seen = new MutationObserver(() => {
      const hit = el.querySelector(".pm-locate");
      if (hit) latest.current(hit.id);
    });
    seen.observe(el, { attributes: true, attributeFilter: ["class"], subtree: true });
    return () => seen.disconnect();
  }, [root]);
}
