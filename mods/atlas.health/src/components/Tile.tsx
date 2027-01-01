// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One number of the days, and the same of the time before. It doesn't say which is better.

import { say } from "../../../../src/kit/lib/words";
import type { Area } from "../health/palette";
import { Badge, type Picture } from "./Icon";

export function Tile({
  name,
  icon,
  area,
  value,
  more,
  before,
}: {
  name: string;
  icon: Picture;
  area: Area;
  value: string | null;
  more?: string;
  /** "6,900 the week before", or the like. */
  before: string | null;
}) {
  return (
    <div className="min-w-0 rounded-[var(--radius)] border border-border bg-surface p-5">
      <dt className="flex items-center gap-2 text-sm text-ink2">
        <Badge of={icon} area={area} small />
        {name}
      </dt>
      <dd className="mt-3 break-words font-num text-3xl font-semibold text-ink">
        {value ?? <span className="text-sm font-normal text-ink3">{say("Nothing known")}</span>}
        {more && <span className="ml-2 text-sm font-normal text-ink2">{more}</span>}
      </dd>
      {before !== null && <dd className="mt-1 text-xs text-ink3">{before}</dd>}
    </div>
  );
}
