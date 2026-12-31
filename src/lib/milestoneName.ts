// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A milestone nobody named is stored under one English word in every language (src-tauri/src/milestones.rs
// finds a project's own deadline by it), and is shown under PM's word for it.

import { say } from "../kit/lib/words";

export const UNNAMED = "deadline";

/** A stored label as the person reads it. */
export const milestoneName = (label: string) => (label === UNNAMED ? say("deadline") : label);

/** What the person typed as it is stored: PM's word for a deadline, or nothing, is no name. */
export const storedMilestoneName = (typed: string) =>
  typed.trim() === "" || typed.trim() === say("deadline") ? UNNAMED : typed.trim();
