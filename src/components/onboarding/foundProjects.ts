// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ProjectOverview } from "../../lib/types";

export const isInbox = (p: ProjectOverview) => p.name.trim().toLowerCase() === "unsorted";

/** The projects worth showing: not the inbox and not the archive, those with most in them first. */
export const foundProjects = (all: ProjectOverview[]) =>
  all
    .filter((p) => !p.archived && !isInbox(p))
    .sort((a, b) => b.doc_count - a.doc_count || a.name.localeCompare(b.name));
