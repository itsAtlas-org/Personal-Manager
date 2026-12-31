// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { say } from "../../kit/lib/words";

/** The small mark beside the user's own name, in the list and on their record (#1307). */
export function YouBadge() {
  return (
    <span className="shrink-0 rounded-full border border-ink4 px-1.5 text-xs font-normal text-ink3">
      {say("You")}
    </span>
  );
}
