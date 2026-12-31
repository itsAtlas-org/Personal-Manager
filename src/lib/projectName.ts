// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's inbox is stored as a project called "Unsorted" in every language (the Rust side finds it by that name),
// and is shown under PM's word for it. Any other project is called what the person called it.

import { say } from "../kit/lib/words";

export const UNSORTED = "Unsorted";

/** A stored project as the person reads it. */
export const projectName = (project: string): string =>
  project === UNSORTED ? say("Unsorted") : project;

/** What the person typed as it is stored: PM's word for the inbox means the inbox. */
export const storedProjectName = (typed: string): string =>
  typed.trim().toLowerCase() === say("Unsorted").toLowerCase() ? UNSORTED : typed.trim();
