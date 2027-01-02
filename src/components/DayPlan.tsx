// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The day's plan as a page (#1444): what to do today with why, what you may have missed, what only you can
// answer, and what the assistant would change, which the host passes in (WaitingChanges.tsx). The model wrote the
// words, which show as plain text; the order, the headings and the links are PM's. A row opens the first thing it
// is about, and the others stand after it. At its end is one small button: the tick of a task to do today, or the
// × of a point that is only worth knowing, which then stays away for a month (`assistant/daily.rs`), with Undo.
// How it is drawn, a look at a time: src/styles/plan.css.

import { useState } from "react";
import { createPortal } from "react-dom";
import type { DayPlan as Plan, DayPlanRow, Finding } from "../lib/types";
import { writeDates } from "../lib/format";
import { putPlanPointAway } from "../lib/ipc";
import { runMutation } from "../lib/runMutation";
import { onTargetClick, readTarget } from "../lib/targets";
import { useTaskTicks } from "./useTaskTicks";
import { UndoStrip, useUndoNotices } from "./people/UndoStrip";
import { Callout, cn, IconButton, VisuallyHidden } from "./ui";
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
  // Gone from the page at the press; the plan comes back without them a moment later.
  const [away, setAway] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const undo = useUndoNotices();
  const ticks = useTaskTicks(plan.focus.flatMap((row) => taskOf(row) ?? []));

  const put = async (key: string, gone: boolean) => {
    const mark = (gone: boolean) =>
      setAway((was) => {
        const now = new Set(was);
        if (gone) now.add(key);
        else now.delete(key);
        return now;
      });
    if (gone) mark(true);
    const done = await runMutation(() => putPlanPointAway(key, gone), setError);
    if (done !== gone) mark(false);
    return done;
  };
  const dismiss = async (key: string) => {
    if (await put(key, true))
      undo.push(
        say("Dismissed. PM won't bring it up for a month."),
        async () => void (await put(key, false)),
        undefined,
        "focus-briefing",
      );
  };
  const left = (rows: DayPlanRow[]) => rows.filter((row) => !away.has(row.key));
  const findings = left(plan.findings).slice(0, short ? FINDINGS_SHORT : undefined);
  const questions = short ? [] : left(plan.questions);
  return (
    // One listener for every link in it, each a real link, so Enter works too.
    <div className="pm-day-plan text-sm text-ink2" onClick={onTargetClick}>
      {plan.focus.length > 0 && (
        <ol aria-label={say("Today's focus")}>
          {plan.focus.map((row, i) => (
            <Row
              key={row.key}
              row={row}
              number={i + 1}
              over={ticks.done(taskOf(row))}
              end={ticks.of(taskOf(row))}
            />
          ))}
        </ol>
      )}
      {findings.length > 0 && (
        <Part title={say("Worth knowing")}>
          {findings.map((row) => (
            <Row key={row.key} row={row} end={<Dismiss onPress={() => void dismiss(row.key)} />} />
          ))}
        </Part>
      )}
      {changes && <Part title={say("Suggested changes")}>{changes}</Part>}
      {questions.length > 0 && (
        <Part title={say("Only you can say")}>
          {questions.map((row) => (
            <Row key={row.key} row={row} end={<Dismiss onPress={() => void dismiss(row.key)} />} />
          ))}
        </Part>
      )}
      {ticks.failure}
      {error && <Callout className="mt-2">{error}</Callout>}
      {undo.notices.length > 0 &&
        // At the foot of the window: a look's glass would hold it inside this panel.
        createPortal(
          <UndoStrip notices={undo.notices} onUndo={undo.undo} onDismiss={undo.dismiss} />,
          document.body,
        )}
    </div>
  );
}

/** The task a row is about first, if it is one. */
function taskOf(row: DayPlanRow): number | undefined {
  const target = readTarget(row.about[0]?.href);
  return target?.kind === "task" ? target.id : undefined;
}

function Dismiss({ onPress }: { onPress: () => void }) {
  return (
    <IconButton
      variant="subtle"
      label={say("Dismiss")}
      title={say("Dismiss: PM won't bring it up for a month")}
      className="pm-plan-end"
      onClick={onPress}
    >
      <span aria-hidden>✕</span>
    </IconButton>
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

/** One row. A number stands before what to do today, and a finding's kind before its words. `over`: whether
 *  its task is done, where that is known better than the plan does. */
function Row({
  row,
  number,
  over = row.over,
  end,
}: {
  row: DayPlanRow;
  number?: number;
  over?: boolean;
  end?: React.ReactNode;
}) {
  const [first, ...others] = row.about;
  return (
    <li className="pm-plan-row" data-opens={first?.href}>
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
        <span className={cn("pm-plan-text", over && "line-through")}>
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
        {over && <VisuallyHidden> {say("(done)")}</VisuallyHidden>}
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
      {end}
    </li>
  );
}
