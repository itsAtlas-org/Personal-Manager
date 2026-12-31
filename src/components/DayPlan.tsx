// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The day's plan as a page (#1444): what to do today with why, what you may have missed, what only you can
// answer, and what the assistant would change, which the host passes in (PlanChanges.tsx). The model wrote the
// words, which show as plain text; the order, the headings and the links are PM's. The words of a row open the
// first thing it is about, and the others stand after it. The end of a row is left free for one small button
// (#1445, #1446). How it is drawn, a look at a time: src/styles/plan.css.

import type { DayPlan as Plan, DayPlanRow, Finding } from "../lib/types";
import { writeDates } from "../lib/format";
import { onTargetClick } from "../lib/targets";
import { cn, VisuallyHidden } from "./ui";
import { say } from "../kit/lib/words";

const FINDINGS: Record<Finding, string> = {
  clash: say("Clash"),
  quiet: say("Gone quiet"),
  gap: say("Missing"),
  overload: say("Too much"),
  resolved: say("Settled"),
};

/** How many findings show while the plan is kept short. */
const FINDINGS_SHORT = 2;

type Lists = Pick<Plan, "focus" | "findings" | "questions">;

/** Whether `short` leaves something out. */
export const planIsCut = (plan: Lists) =>
  plan.findings.length > FINDINGS_SHORT || plan.questions.length > 0;

export function DayPlan({
  plan,
  short = false,
  changes,
}: {
  plan: Lists;
  short?: boolean;
  /** The rows of what it suggests to change, where there are any to show. */
  changes?: React.ReactNode;
}) {
  const findings = short ? plan.findings.slice(0, FINDINGS_SHORT) : plan.findings;
  const questions = short ? [] : plan.questions;
  return (
    // One listener for every link in it, each a real link, so Enter works too.
    <div className="pm-day-plan text-sm text-ink2" onClick={onTargetClick}>
      {plan.focus.length > 0 && (
        <ol aria-label={say("Today's focus")}>
          {plan.focus.map((row, i) => (
            <Row key={row.key} row={row} number={i + 1} />
          ))}
        </ol>
      )}
      {findings.length > 0 && (
        <Part title={say("Worth knowing")}>
          {findings.map((row) => (
            <Row key={row.key} row={row} />
          ))}
        </Part>
      )}
      {changes && <Part title={say("Suggested changes")}>{changes}</Part>}
      {questions.length > 0 && (
        <Part title={say("Only you can say")}>
          {questions.map((row) => (
            <Row key={row.key} row={row} />
          ))}
        </Part>
      )}
    </div>
  );
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <h3 className="pm-day-part">{title}</h3>
      <ul aria-label={title}>{children}</ul>
    </>
  );
}

/** One row. A number stands before what to do today, and a finding's kind before its words. */
function Row({ row, number }: { row: DayPlanRow; number?: number }) {
  const [first, ...others] = row.about;
  return (
    <li className="pm-plan-row">
      {number && (
        <span aria-hidden className="pm-plan-mark font-num">
          {number}
        </span>
      )}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {row.finding && (
          <span className="pm-plan-tag" data-finding={row.finding}>
            {FINDINGS[row.finding]}
            <VisuallyHidden>: </VisuallyHidden>
          </span>
        )}
        <span className={cn("pm-plan-text", row.over && "line-through")}>
          {first ? (
            <a
              href={first.href}
              title={say("Open {label}", { label: first.label })}
              className="hover:underline"
            >
              {writeDates(row.text)}
            </a>
          ) : (
            writeDates(row.text)
          )}
        </span>
        {row.over && <VisuallyHidden> {say("(done)")}</VisuallyHidden>}
        {row.check && (
          <span
            className="ml-1.5 whitespace-nowrap text-xs text-ink3 underline decoration-dotted"
            title={say("This rests on something PM can't see, such as opening hours or a price.")}
          >
            {say("Check this")}
          </span>
        )}
        {(row.why || others.length > 0) && (
          <span className="pm-plan-why">
            {row.why && (
              <>
                <VisuallyHidden>{/[.!?:…。！？]$/.test(row.text) ? " " : ". "}</VisuallyHidden>
                {writeDates(row.why)}
              </>
            )}
            {others.map((a, i) => (
              <span key={a.href}>
                {(row.why || i > 0) && " · "}
                <a
                  href={a.href}
                  title={say("Open {label}", { label: a.label })}
                  className="hover:underline"
                >
                  {a.label}
                </a>
              </span>
            ))}
          </span>
        )}
      </div>
    </li>
  );
}
