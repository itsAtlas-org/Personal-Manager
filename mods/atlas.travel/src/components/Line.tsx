// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One thing that a trip holds, with the way to change it.

import { Button } from "../../../../src/kit";
import { say, sayWith } from "../../../../src/kit/lib/words";

export function Line({
  title,
  about,
  reference = "",
  onEdit,
}: {
  title: string;
  about: string;
  reference?: string;
  onEdit: () => void;
}) {
  return (
    <li className="flex items-start justify-between gap-4 border-l-2 border-rule pl-3">
      <div className="min-w-0 text-xs text-ink3">
        <p className="break-words text-sm text-ink2">{title}</p>
        <p className="break-words font-num">{about}</p>
        {reference !== "" && (
          <p className="break-words">
            {sayWith("Booking reference <span>{reference}</span>", {
              span: (c) => <span className="select-all font-num text-ink2">{c}</span>,
              reference,
            })}
          </p>
        )}
      </div>
      <Button
        size="sm"
        variant="tertiary"
        className="shrink-0"
        aria-label={say("Edit {title}", { title })}
        onClick={onEdit}
      >
        {say("Edit")}
      </Button>
    </li>
  );
}
