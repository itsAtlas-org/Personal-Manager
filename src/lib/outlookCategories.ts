// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The categories on an Outlook event (#1490), which PM's copy keeps as its label: a mark and the list of
// names (`outlook_categories::key_of`).

import type { CalendarEvent } from "./types";

const MARK = "categories:";

export function categoriesOn(event: Pick<CalendarEvent, "event_label_id">): string[] {
  const key = event.event_label_id;
  if (!key?.startsWith(MARK)) return [];
  try {
    const names: unknown = JSON.parse(key.slice(MARK.length));
    return Array.isArray(names) ? names.filter((n) => typeof n === "string") : [];
  } catch {
    return [];
  }
}
