// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The daily briefing — a short "here's your picture today" synthesis (Step 7), rendered wherever the
// user has asked to see it. Lifted out of FocusView so the Focus card, the sidebar panel and the
// floating panel are literally the same component reading the same provider, rather than three
// copies that drift.
//
// The variants differ only in chrome (a Card vs. a bare block, heading size, how much vertical room
// the text may take). The body, the empty/generating states and the Refresh control are shared —
// which is the point: a change to how a briefing reads lands everywhere at once.
//
// With the assistant on, its plan for today takes the place of the text (#1444, DayPlan.tsx), and Refresh is
// "Plan again". What it suggests to change stands in it, each with its own yes and no. Without one, the briefing shows as ever, with why there is none under it.

import { useLayoutEffect, useRef, useState } from "react";
import { Button, Callout, RefreshIcon } from "./ui";
import { Markdown } from "../lib/markdown";
import { formatDateTime, writeDates } from "../lib/format";
import { useBriefing } from "../lib/briefing";
import { onTargetClick } from "../lib/targets";
import { DayPlan, planIsCut } from "./DayPlan";
import { PlanChanges, usePlanChanges } from "./assistant/PlanChanges";
import { say, sayCount } from "../kit/lib/words";

/** How much chrome the briefing wears. `card` is the Focus tab's full-width card; `panel` is the
 *  compact form used by the sidebar footer and the floating panel, where vertical room is scarce. */
export type BriefingVariant = "card" | "panel";

function RefreshButton({
  busy,
  planned,
  onRefresh,
}: {
  busy: boolean;
  planned: boolean;
  onRefresh: () => void;
}) {
  // The sign alone (Atlas, 30-12-2026), as in the Calendar and Mail. Its name is what the tooltip starts
  // with, so who reads it there can say it.
  const name = planned ? say("Plan again") : say("Refresh");
  const does = planned
    ? say("have the assistant look over everything and plan today")
    : say("write today's briefing from your current tasks, projects and calendar");
  return (
    <Button
      variant="tertiary"
      size="sm"
      onClick={onRefresh}
      disabled={busy}
      aria-label={name}
      aria-busy={busy || undefined}
      title={say("{name}: {text}", { name, text: does })}
    >
      <RefreshIcon spinning={busy} />
    </Button>
  );
}

/**
 * Today's briefing. Reads the shared provider, so every mounted instance shows the same text and one
 * Refresh updates all of them.
 *
 * With nothing stored yet it still draws its heading and Refresh, so a first run and a failed one
 * ("Couldn't refresh: …", e.g. no AI provider) have somewhere to show. A day with nothing to brief on
 * is not this case: the backend stores a calm "nothing needs you today" for it. A host with no room
 * to spare (the sidebar) passes `hideWhenEmpty` and keeps its zero-height empty state instead; the
 * in-app floating panel hides itself the same way (BriefingPanel). The always-on-top briefing window
 * deliberately shows the empty card with its Refresh: the user opened it on purpose.
 */
export function Briefing({
  variant = "card",
  className = "",
  fill = false,
  hideWhenEmpty = false,
}: {
  variant?: BriefingVariant;
  className?: string;
  /** Panel variant only: grow the text to the host's height instead of stopping at `max-h-48`.
   *  For hosts the USER can resize — the OS briefing window and the in-app floating panel — where a
   *  fixed cap left the window growing while the text stayed pinned, i.e. dead space below
   *  "Updated …". The sidebar must NOT pass it: there the cap is load-bearing, keeping a long
   *  briefing from pushing the nav out of reach. */
  fill?: boolean;
  /** Render nothing at all while there is no briefing and none is being generated, so an
   *  enabled-but-empty host leaves no stray box behind. */
  hideWhenEmpty?: boolean;
}) {
  const { briefing, busy, error, requestRefresh } = useBriefing();
  const text = briefing?.briefing.trim() ?? "";
  const plan = briefing?.plan ?? null;
  const changes = usePlanChanges(plan !== null);
  const suggested = changes.entries.length;
  const [all, setAll] = useState(false);
  // Whether the card's few lines really cut this text, which only the drawn box can say: it turns on
  // the width, the font and the text size. Where nothing is laid out there is no box to read, so a
  // long text counts as cut.
  const clamp = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = clamp.current?.querySelector<HTMLElement>(".pm-inline-md");
    if (all) return;
    if (!el) return setCut(false);
    const measure = () =>
      setCut(
        el.clientHeight > 0
          ? el.scrollHeight > el.clientHeight + 1
          : text.length > 220 || text.split("\n").length > 3,
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [text, all, variant]);
  if (!text && !plan && !busy && hideWhenEmpty) return null;

  const onRefresh = () => void requestRefresh();
  const isCard = variant === "card";
  const body = plan ? (
    <DayPlan
      plan={plan}
      short={isCard && !all}
      changes={suggested > 0 && !(isCard && !all) && <PlanChanges {...changes} />}
    />
  ) : text ? (
    <div className="pm-inline-md text-sm leading-relaxed text-ink2" onClick={onTargetClick}>
      <Markdown>{writeDates(text)}</Markdown>
    </div>
  ) : busy ? (
    <p className="text-sm text-ink3">{say("Putting together your briefing…")}</p>
  ) : (
    <p className="text-sm text-ink3">{say("No briefing yet. Refresh to write one.")}</p>
  );
  // The time as well as the day: a Refresh that works on unchanged facts reads much like the old
  // briefing, and a date-only stamp could not tell the user it had run at all.
  const updated = plan ? (
    <p className="mt-2 text-xs text-ink3">
      {plan.checked_at
        ? say("Planned {madeAt}. Looked again {checkedAt}: nothing has changed since.", {
            madeAt: formatDateTime(plan.made_at),
            checkedAt: formatDateTime(plan.checked_at),
          })
        : say("Planned {madeAt}", { madeAt: formatDateTime(plan.made_at) })}
    </p>
  ) : (
    text &&
    briefing?.updated_at && (
      <p className="mt-2 text-xs text-ink3">
        {say("Updated {updatedAt}{x}", {
          updatedAt: formatDateTime(briefing.updated_at),
          x: briefing.note && `. ${briefing.note}`,
        })}
      </p>
    )
  );
  // Only a failure the user asked for (their Refresh click): the briefing itself stays as it was.
  // Kept OUT of the sidebar's `max-h-48` text box, so a long message neither scrolls away with the
  // text nor pushes the box taller; it gets its own small cap instead.
  const failure = error && (
    <Callout
      as="p"
      live={false}
      role="status"
      className={`mt-2 shrink-0 [overflow-wrap:anywhere] ${variant === "panel" && !fill ? "max-h-24 overflow-y-auto" : ""}`}
    >
      {say("Couldn't refresh: {error}", { error })}
    </Callout>
  );

  const more = plan ? planIsCut(plan) || suggested > 0 : text && (cut || all);
  const readAll =
    suggested > 0
      ? sayCount(
          suggested,
          "Read it all, with {n} suggested change",
          "Read it all, with {n} suggested changes",
        )
      : say("Read it all");
  if (isCard) {
    return (
      <section className={`pm-sec pm-briefing mb-6 ${className}`} data-help="focus-briefing">
        <div className="mb-1 flex items-center justify-between gap-2">
          <h2 className="pm-h2">{say("Today")}</h2>
          <RefreshButton busy={busy} planned={plan !== null} onRefresh={onRefresh} />
        </div>
        {/* A long one is cut to a few lines under the headline, with the rest a press away. */}
        <div ref={clamp} className={all || plan ? "" : "pm-clamp"} data-cut={cut ? "" : undefined}>
          {body}
        </div>
        {more && (
          <Button
            variant="tertiary"
            size="sm"
            className="-ml-2"
            onClick={() => setAll((v) => !v)}
            aria-expanded={all}
          >
            {all ? say("Show less") : readAll}
          </Button>
        )}
        {updated}
        {failure}
      </section>
    );
  }

  // Panel: no Card chrome (the host supplies its own) and a smaller heading. The text scrolls inside
  // a bounded box in the sidebar, where growing would push the nav out of reach — but in a
  // user-resizable host (`fill`) it takes the height it is given, so the window and its content grow
  // together instead of leaving a black gap under "Updated …".
  return (
    <div
      className={`${fill ? "flex h-full min-h-0 flex-col" : ""} ${className}`}
      data-help="focus-briefing"
    >
      <div className="mb-1 flex shrink-0 items-center justify-between gap-2">
        <h2 className="text-xs font-semibold text-ink3">{say("Today")}</h2>
        <RefreshButton busy={busy} planned={plan !== null} onRefresh={onRefresh} />
      </div>
      <div className={fill ? "min-h-0 flex-1 overflow-y-auto" : "max-h-48 overflow-y-auto"}>
        {body}
      </div>
      {/* A briefing window made as small as it goes has room for the text or for this. */}
      {updated && <div className={fill ? "[@media(max-height:16rem)]:hidden" : ""}>{updated}</div>}
      {failure}
    </div>
  );
}
