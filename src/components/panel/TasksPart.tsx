// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Focus's "Today's tasks" in the small always-on-top window. A task is ticked off here and opens in the main
// window. A chunk of its own, loaded when it is asked for.

import { openTarget, TARGET_PREFIX } from "../../lib/targets";
import { FocusToday } from "../FocusToday";

export const TasksPart = () => (
  <FocusToday
    onOpenProject={(name) => openTarget(`${TARGET_PREFIX}project/${encodeURIComponent(name)}`)}
    onOpenTask={(id) => openTarget(`${TARGET_PREFIX}task/${id}`)}
  />
);
