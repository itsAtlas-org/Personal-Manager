// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The wait before a button of the "Map data" window that asks the network can be pressed. A mod chooses
// when the window appears, so it could have the person double-click where the button is about to be: a
// press does nothing until the button has been there for as long as PM's other questions wait.

import { useLayoutEffect, useState } from "react";

import { PROMPT_GUARD_MS } from "../mods/ModPermissionPrompt";

/** Whether to hold still. The wait starts when `shown` becomes true, which is when the button is there to
 *  press, and not when the window opened: reading what is here can take longer than the wait. */
export function useHold(shown: boolean): boolean {
  const [waited, setWaited] = useState(false);
  // A layout effect, so the wait starts in the commit that paints the button.
  useLayoutEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setWaited(true), PROMPT_GUARD_MS);
    return () => {
      clearTimeout(t);
      setWaited(false);
    };
  }, [shown]);
  return !(shown && waited);
}
