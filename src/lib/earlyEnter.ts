// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A form that opens already filled in, with focus on the field where Enter saves, would be saved
// unseen by a doubled Enter: the one that asked for it, pressed twice. So Enter is ignored for a
// moment after such a form opens. It compares times, so there is no timer to leave running.

import { useState } from "react";

export const EARLY_ENTER_MS = 400;

/** Whether an Enter pressed now is too soon to act on. `guarded` is false for a form opened any
 *  other way, where it never is. Call it from the component that mounts as the form opens. */
export function useEarlyEnter(guarded: boolean): () => boolean {
  const [opened] = useState(() => performance.now());
  return () => guarded && performance.now() - opened < EARLY_ENTER_MS;
}
