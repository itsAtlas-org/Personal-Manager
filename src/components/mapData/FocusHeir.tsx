// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A control of the "Map data" window that can go away while the keyboard is on it: a download ends and its
// Stop goes, a choice is undone and so is the button that undid it. The browser would drop the focus to the
// page, behind the window, so it goes to the nearest control that stays.

import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

/** Only when it really went: React runs an effect's cleanup for less than that. */
function handOn(gone: HTMLElement, heirs: readonly (RefObject<HTMLElement | null> | undefined)[]) {
  if (!gone.isConnected) heirs.find((heir) => heir?.current)?.current?.focus();
}

export function FocusHeir({
  heir,
  orElse,
  children,
}: {
  /** The control that gets the focus when the one in here goes with it. */
  heir: RefObject<HTMLElement | null>;
  /** What gets it when that one went too, as with a whole row. */
  orElse?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const here = box.current;
    return () => {
      // Runs before the control leaves the page, which is the last moment that knows where the focus is.
      if (!here?.contains(document.activeElement)) return;
      queueMicrotask(() => handOn(here, [heir, orElse]));
    };
  }, [heir, orElse]);
  return (
    <span ref={box} className="contents">
      {children}
    </span>
  );
}
