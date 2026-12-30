// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A headed list of the page.

import { useId, type ReactNode } from "react";

export function Group({
  title,
  help,
  children,
}: {
  title: string;
  help:
    | "finances-subscriptions"
    | "finances-import"
    | "finances-google"
    | "finances-statements"
    | "finances-found";
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-help={help}>
      <h2
        id={id}
        className="pm-h2 border-b border-rule pb-2 font-head text-xl font-semibold text-ink"
      >
        {title}
      </h2>
      <ul className="divide-y divide-rule">{children}</ul>
    </section>
  );
}
