// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A headed part of the page.

import { useId, type ReactNode } from "react";

export function Section({
  title,
  help,
  beside,
  children,
}: {
  title: string;
  help?:
    | "travel-trips"
    | "travel-diary"
    | "travel-costs"
    | "travel-passport"
    | "travel-regions"
    | "travel-documents";
  /** What stands at the end of the heading's line. */
  beside?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-help={help}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-rule pb-2">
        <h2 id={id} className="pm-h2 font-head text-xl font-semibold text-ink">
          {title}
        </h2>
        {beside}
      </div>
      {children}
    </section>
  );
}
