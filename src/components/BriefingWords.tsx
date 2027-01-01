// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The written briefing as a page: what matters most, then short lines under a heading each, like the
// assistant's plan (DayPlan.tsx), whose way of drawing it in each look it shares (src/styles/plan.css).

import { Fragment } from "react";
import { Markdown } from "../lib/markdown";
import { writeDates } from "../lib/format";
import { onTargetClick } from "../lib/targets";
import { BRIEFING_GROUPS, type BriefingText } from "../lib/briefingText";

export function BriefingWords({ text }: { text: BriefingText }) {
  const grouped = text.groups.length > 0;
  return (
    // One listener for every link in it, each a real link, so Enter works too.
    <div className="pm-day-plan text-sm text-ink2" onClick={onTargetClick}>
      {text.lead && (
        <div className={`pm-inline-md leading-relaxed ${grouped ? "pm-briefing-lead" : ""}`}>
          <Markdown>{writeDates(text.lead)}</Markdown>
        </div>
      )}
      {text.groups.map((g) => (
        <Fragment key={g.key}>
          <h3 className="pm-day-part">{BRIEFING_GROUPS[g.key]}</h3>
          <ul aria-label={BRIEFING_GROUPS[g.key]}>
            {g.lines.map((line, i) => (
              <li key={i} className="pm-plan-row">
                <span aria-hidden className="pm-briefing-dot" data-group={g.key} />
                <div className="pm-inline-md min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <Markdown>{writeDates(line)}</Markdown>
                </div>
              </li>
            ))}
          </ul>
        </Fragment>
      ))}
    </div>
  );
}
