// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The credits at the end of a list: what each publisher whose stories are shown, or summed up in the
// briefing, asks to have said, and its terms.

import { SOURCES } from "../news/sources";
import type { SourceId } from "../news/types";
import { OutLink, QUIET_LINK } from "./OutLink";
import { say } from "../../../../src/kit/lib/words";

export function Credits({
  shown,
  excerpts = true,
}: {
  shown: ReadonlySet<SourceId>;
  /** There are stories above, and not only a briefing written from some. */
  excerpts?: boolean;
}) {
  if (shown.size === 0) return null;
  return (
    <footer className="mt-8 space-y-2 border-t border-rule pt-4 text-xs leading-relaxed text-ink3">
      {excerpts && (
        <p>
          {say(
            "The text under a headline is the publisher's own: its summary, or the start of the story. It is shortened where it ends in “…”.",
          )}
        </p>
      )}
      <ul className="space-y-1">
        {SOURCES.filter((s) => shown.has(s.id)).map((s) => (
          <li key={s.id}>
            <span className="text-ink2">{s.name}</span>. {s.credit}{" "}
            <OutLink href={s.terms.url} className={QUIET_LINK}>
              {s.terms.label}
            </OutLink>
          </li>
        ))}
      </ul>
    </footer>
  );
}
