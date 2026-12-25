// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the keyboard goes when what it was on goes away: to the map, instead of to nothing.

import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { MapEngine } from "../map/engine";

type Engine = () => MapEngine | null;

/** The keyboard is somewhere in `part`. */
export const holdsKeyboard = (part: Element | null): boolean =>
  part?.contains(document.activeElement) ?? false;

/** Put the keyboard on the map. While the person is elsewhere, in another app or in one of PM's own windows,
 *  this waits until they are back: from in here it would take the keyboard away from what they are doing. */
export function giveKeyboard(engine: Engine): void {
  if (document.hasFocus()) {
    engine()?.focus();
    return;
  }
  const onBack = () => {
    if (document.activeElement === document.body) engine()?.focus();
  };
  window.addEventListener("focus", onBack, { once: true });
}

/** Buttons that come and go. When they go with the keyboard on one of them, the map gets it. */
export function Passing({ engine, children }: { engine: Engine; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const part = box.current;
    return () => {
      if (holdsKeyboard(part)) giveKeyboard(engine);
    };
  }, [engine]);
  return (
    <div ref={box} className="contents">
      {children}
    </div>
  );
}
