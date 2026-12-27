// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the keyboard goes: to what the person has just opened, and to the map, instead of to nothing, when
// what it was on goes away.

import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import type { MapEngine } from "../map/engine";

type Engine = () => MapEngine | null;

/** The keyboard is somewhere in `part`. */
export const holdsKeyboard = (part: Element | null): boolean =>
  part?.contains(document.activeElement) ?? false;

/** Move the keyboard. While the person is elsewhere, in another app or in one of PM's own windows, this waits
 *  until they are back: from in here it would take the keyboard away from what they are doing. */
export function whenHere(move: () => void): void {
  if (document.hasFocus()) {
    move();
    return;
  }
  const onBack = () => {
    if (document.activeElement === document.body) move();
  };
  window.addEventListener("focus", onBack, { once: true });
}

/** Put the keyboard on the map. */
export const giveKeyboard = (engine: Engine): void => whenHere(() => engine()?.focus());

/** The keyboard is to go to what opens next. The press that opens it makes the wish, and what opens takes it,
 *  once: the same thing coming back by itself later leaves the keyboard where it is. */
export interface Wish {
  make(): void;
  /** Whether there was one. There is none after this. */
  take(): boolean;
}

export function useWish(): Wish {
  const isMade = useRef(false);
  return useMemo(
    () => ({
      make() {
        isMade.current = true;
      },
      take() {
        const was = isMade.current;
        isMade.current = false;
        return was;
      },
    }),
    [],
  );
}

/** Give `part` the keyboard when that is wished for, also when it is open already. */
export function useWished(wish: Wish, part: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (wish.take()) whenHere(() => part.current?.focus({ preventScroll: true }));
  });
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
