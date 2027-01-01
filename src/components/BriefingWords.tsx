// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The written briefing as a page: what matters most, then short lines under a heading each, like the
// assistant's plan (DayPlan.tsx), whose way of drawing it in each look it shares (src/styles/plan.css). A line is
// pressed anywhere to open the first thing it names, and one about a task has its tick where the dot is.

import { Fragment } from "react";
import { Markdown } from "../lib/markdown";
import { writeDates } from "../lib/format";
import { onTargetClick, readTarget, TARGET_PREFIX } from "../lib/targets";
import { useTaskTicks } from "./useTaskTicks";
import { BRIEFING_GROUPS, type BriefingText } from "../lib/briefingText";
import { cn } from "./ui";

/** The first thing of PM's that a line links to: what the whole line is about. */
function firstLink(line: string): string | undefined {
  const href = /\]\((#[^)\s]+)\)/.exec(line)?.[1];
  return href?.startsWith(TARGET_PREFIX) ? href : undefined;
}

function taskOf(href: string | undefined): number | undefined {
  const target = readTarget(href);
  return target?.kind === "task" ? target.id : undefined;
}

export function BriefingWords({ text }: { text: BriefingText }) {
  const grouped = text.groups.length > 0;
  const tasks = text.groups.flatMap((g) => g.lines.flatMap((l) => taskOf(firstLink(l)) ?? []));
  const ticks = useTaskTicks(tasks);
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
            {g.lines.map((line, i) => {
              const href = firstLink(line);
              const tick = ticks.of(taskOf(href));
              return (
                <li key={i} className="pm-plan-row" data-opens={href}>
                  {tick ?? <span aria-hidden className="pm-briefing-dot" data-group={g.key} />}
                  <div
                    className={cn(
                      "pm-inline-md min-w-0 flex-1 [overflow-wrap:anywhere]",
                      ticks.done(taskOf(href)) && "line-through opacity-60",
                    )}
                  >
                    <Markdown>{writeDates(line)}</Markdown>
                  </div>
                </li>
              );
            })}
          </ul>
        </Fragment>
      ))}
      {ticks.failure}
    </div>
  );
}
