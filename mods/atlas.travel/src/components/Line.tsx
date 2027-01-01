// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One thing that a trip holds, with the way to change it.

import type { ReactNode } from "react";
import { Button, cn } from "../../../../src/kit";
import { say, sayWith } from "../../../../src/kit/lib/words";

export function Line({
  title,
  about,
  reference = "",
  icon,
  onEdit,
}: {
  title: string;
  about: string;
  reference?: string;
  /** What kind of thing it is, which the words say as well. */
  icon?: ReactNode;
  onEdit: () => void;
}) {
  return (
    <li
      className={cn("flex items-start gap-3", icon === undefined && "border-l-2 border-rule pl-3")}
    >
      {icon !== undefined && (
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-ink2">
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1 text-xs text-ink3">
        <p className="break-words text-sm text-ink2">{title}</p>
        {about !== "" && <p className="break-words font-num">{about}</p>}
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
