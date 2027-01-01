// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A headed list of the page.

import { useId, type ReactNode } from "react";

export function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2
        id={id}
        className="pm-h2 border-b border-rule pb-2 font-head text-lg font-semibold text-ink"
      >
        {title}
      </h2>
      <ul className="divide-y divide-rule">{children}</ul>
    </section>
  );
}

/** One line of it: what it is, a smaller line about it, and what can be done. */
export function Row({
  title,
  about,
  children,
}: {
  title: ReactNode;
  about?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="break-words text-sm text-ink">{title}</div>
        {about !== undefined && about !== "" && (
          <div className="break-words text-xs text-ink3">{about}</div>
        )}
      </div>
      {children !== undefined && <div className="flex shrink-0 flex-wrap gap-2">{children}</div>}
    </li>
  );
}
