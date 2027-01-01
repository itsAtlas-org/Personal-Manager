// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { SectionLabel, Skeleton } from "../ui";
import { sectionsFor, type SettingsTab } from "./registry";

/** A page of Settings whose controls wait for an answer from PM: its sections with their headings, so that
 *  the page and the list beside it are there from the first moment. */
export function PageReading({ tab }: { tab: SettingsTab }) {
  return sectionsFor(tab).map((s) => (
    <div
      key={s.id}
      id={s.id}
      data-settings-section
      aria-busy="true"
      className="pm-set-section pm-set-rows"
    >
      <SectionLabel>{s.label}</SectionLabel>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  ));
}
