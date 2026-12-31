// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Meeting } from "../../lib/types";
import { cn } from "../ui/cn";

/** The last words of a meeting while they come, each with who said it unless that is the one before. */
export function MeetingLines({ meeting, className }: { meeting: Meeting; className?: string }) {
  const { words, saying } = meeting;
  const lines = [...words, ...saying];
  return lines.map(({ who, text }, i) => (
    <p key={i} className={cn(className, i >= words.length && "text-ink3")}>
      {who && who !== lines[i - 1]?.who && (
        <>
          <b className="font-medium text-ink2">{who}</b>{" "}
        </>
      )}
      {text}
    </p>
  ));
}
