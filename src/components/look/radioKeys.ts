// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { KeyboardEvent } from "react";

/** The arrow keys of a radio group built from buttons: the next or previous choice is chosen and takes
 *  the keyboard, as a native radio group does. The group holds one Tab stop (give the others -1). */
export function radioKeys<T extends string>(
  ids: readonly T[],
  value: T,
  choose: (next: T) => void,
) {
  return (e: KeyboardEvent<HTMLElement>) => {
    const at = ids.indexOf(value);
    let to: number;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") to = (at + 1) % ids.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") to = (at - 1 + ids.length) % ids.length;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = ids.length - 1;
    else return;
    e.preventDefault();
    choose(ids[to]);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus();
  };
}
