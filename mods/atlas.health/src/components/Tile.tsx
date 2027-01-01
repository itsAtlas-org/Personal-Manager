// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One number of the days, and the same of the time before. It doesn't say which is better.

import { say } from "../../../../src/kit/lib/words";

export function Tile({
  name,
  value,
  more,
  before,
}: {
  name: string;
  value: string | null;
  more?: string;
  /** "6,900 the week before", or how it lies beside what is usual. */
  before: string | null;
}) {
  return (
    <div className="min-w-0 rounded-[var(--radius)] border border-border bg-surface p-4">
      <dt className="text-xs text-ink3">{name}</dt>
      <dd className="break-words font-num text-2xl font-semibold text-ink">
        {value ?? <span className="text-sm font-normal text-ink3">{say("Nothing known")}</span>}
        {more && <span className="ml-2 text-sm font-normal text-ink2">{more}</span>}
      </dd>
      {before !== null && <dd className="text-xs text-ink3">{before}</dd>}
    </div>
  );
}
