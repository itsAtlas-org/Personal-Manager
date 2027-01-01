// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's plan of the day (#1444), in its tab: the plan itself, what one costs before you press the
// button, when PM makes it, and what it may cost in a month. The first is always yours to start, and the
// line above the button says what that takes. Which model writes it is chosen in Settings, AI & Models.
//
// In developer mode the same facts can go to a second model, to compare the two.

import { useCallback, useEffect, useState } from "react";
import { useKeepRead, useLastRead } from "../../lib/kept";
import {
  assistantPlan,
  compareDayPlans,
  onBriefingUpdated,
  planTheDay,
  routeStatus,
  setAssistantPlan,
} from "../../lib/ipc";
import { usePlanning } from "../../lib/briefing";
import { useDevMode } from "../../lib/capabilities";
import { limitFieldText, parseLimit } from "../../lib/dailyLimit";
import { formatClock, formatDateTime, shortModel } from "../../lib/format";
import type { ComparedPlan, DayPlanState, RouteRow } from "../../lib/types";
import { DayPlan } from "../DayPlan";
import { PlanningBar } from "../PlanningBar";
import { Button, Callout, Card, Input, SectionLabel, Select, Skeleton, Toggle } from "../ui";
import { say, sayCount } from "../../kit/lib/words";

/** The hours a day can begin at. */
const HOURS = Array.from({ length: 12 }, (_, h) => h);

const hourLabel = (h: number) => formatClock(new Date(2026, 0, 1, h));

/** "$0.03", and "less than $0.01" where cents would say nothing. */
const dollars = (usd: number) =>
  usd > 0 && usd < 0.01 ? say("less than $0.01") : `$${usd.toFixed(2)}`;

export function DailyPlan({ onOpenModels }: { onOpenModels?: () => void }) {
  const { devMode } = useDevMode();
  const [now, setNow] = useState<DayPlanState | null>(useLastRead("assistant.plan", null));
  useKeepRead("assistant.plan", now);
  const [asked, setBusy] = useState(false);
  const planning = usePlanning();
  const busy = asked || planning !== null;
  const [error, setError] = useState<string | null>(null);

  const take = useCallback(async (asked: Promise<DayPlanState>) => {
    try {
      setNow(await asked);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void take(assistantPlan());
    // The schedule, or Refresh somewhere else, may have made one.
    const heard = onBriefingUpdated(() => void take(assistantPlan()));
    return () => void heard.then((stop) => stop()).catch(() => {});
  }, [take]);

  async function plan() {
    setBusy(true);
    await take(planTheDay());
    setBusy(false);
  }

  const first = now !== null && now.plan === null;
  const failed = error ?? (now?.plan?.current ? null : now?.error);
  return (
    <section
      id="sec-assistant-plan"
      className="@container"
      data-settings-section
      aria-labelledby="assistant-plan"
      aria-busy={busy}
      data-help="assistant-plan"
    >
      <SectionLabel
        id="assistant-plan"
        action={
          now &&
          !first && (
            <Button variant="tertiary" disabled={busy || !now.estimate} onClick={() => void plan()}>
              {busy ? say("Planning…") : say("Plan again")}
            </Button>
          )
        }
      >
        {say("Daily plan")}
      </SectionLabel>
      {planning && <PlanningBar planning={planning} className="mt-3" />}
      {failed && (
        <Callout size="md" className="mt-3">
          {failed}
        </Callout>
      )}
      {!now && !error && <Skeleton className="mt-3 h-40 w-full" />}
      {now && (
        <div className="mt-3 grid gap-4">
          {now.plan ? (
            <div>
              <DayPlan plan={now.plan} />
              <p className="mt-3 text-xs text-ink3">{about(now.plan)}</p>
            </div>
          ) : (
            <div className="grid justify-items-start gap-3 text-sm text-ink2">
              <p>
                {say(
                  "The assistant looks over everything in PM and plans your day: what to do first, what you may have missed, and what only you can answer. The first time it goes through each project, so that takes longer. After that it makes a new plan every day by itself, and it shows on the Focus tab in place of the briefing.",
                )}
              </p>
              <Button
                variant="primary"
                disabled={busy || !now.estimate}
                onClick={() => void plan()}
              >
                {busy ? say("Planning…") : say("Plan my day")}
              </Button>
            </div>
          )}
          <div className="grid gap-3 border-t border-rule pt-4 text-sm text-ink2">
            <p>
              {takes(now)}{" "}
              {onOpenModels && !now.estimate && (
                <button type="button" className="underline" onClick={onOpenModels}>
                  {say("Choose a model")}
                </button>
              )}
            </p>
            <Choices
              now={now}
              disabled={busy}
              onChange={(h, l, m) => take(setAssistantPlan(h, l, m))}
            />
          </div>
        </div>
      )}
      {devMode && now?.estimate && <Compare />}
    </section>
  );
}

/** When it was made, by what, and what it cost. */
function about(plan: NonNullable<DayPlanState["plan"]>): string {
  const words = { when: formatDateTime(plan.made_at), model: shortModel(plan.model) };
  const made = plan.current
    ? say("Planned {when} by {model}", words)
    : say("An earlier plan, from {when} by {model}", words);
  const looked = plan.checked_at
    ? ` ${say("PM looked again {checkedAt}, and nothing has changed since.", { checkedAt: formatDateTime(plan.checked_at) })}`
    : "";
  return say("{made}{cost}.{looked}", { made, cost: cost(plan), looked });
}

function cost({ local, cost_usd }: { local: boolean; cost_usd: number | null }): string {
  if (local) return say(", on your own server");
  return cost_usd === null
    ? say(", at a price PM doesn't know")
    : say(", for {costUsd}", { costUsd: dollars(cost_usd) });
}

/** What the next plan is likely to take. */
function takes({ estimate, plan }: DayPlanState): string {
  if (!estimate) return say("No AI model is set up for it yet.");
  const { model, local, usd, requests } = estimate;
  const by = plan
    ? say("The next plan is written by {model}", { model: shortModel(model) })
    : say("The first plan is written by {model}", { model: shortModel(model) });
  const asks = sayCount(requests, "one request", "{n} requests");
  if (local) return say("{by}, in {asks} to your own server, which cost nothing.", { by, asks });
  return usd === null
    ? say("{by}, in {asks}. PM doesn't know its price.", { by, asks })
    : say("{by}, in {asks}, for about {usd}.", { by, asks, usd: dollars(usd) });
}

function Choices({
  now,
  disabled,
  onChange,
}: {
  now: DayPlanState;
  disabled: boolean;
  onChange: (hour: number, limit: number | null, mail: boolean) => Promise<void>;
}) {
  const kept = now.limit_usd === null ? "" : limitFieldText(now.limit_usd);
  const [text, setText] = useState(kept);
  const [wrong, setWrong] = useState(false);
  useEffect(() => setText(kept), [kept]);

  function save() {
    const limit = text.trim() ? parseLimit(text) : null;
    const bad = text.trim() !== "" && limit === null;
    setWrong(bad);
    if (!bad && text.trim() !== kept) void onChange(now.hour, limit, now.mail);
  }

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      <label className="flex items-center gap-2">
        {say("Ready from")}
        <Select
          value={now.hour}
          disabled={disabled}
          onChange={(e) => void onChange(Number(e.target.value), now.limit_usd, now.mail)}
        >
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {hourLabel(h)}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex items-center gap-2">
        <span className="shrink-0">{say("At most, in dollars a month")}</span>
        <Input
          data-dictation="off"
          style={{ width: "6rem" }}
          inputMode="decimal"
          placeholder={say("No limit")}
          value={text}
          disabled={disabled}
          aria-invalid={wrong || undefined}
          onChange={(e) => setText(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => e.key === "Enter" && save()}
        />
      </label>
      <span className="text-xs text-ink3">
        {now.unpriced > 0
          ? say("At least {spentUsd} this month", { spentUsd: dollars(now.spent_usd) })
          : say("{spentUsd} this month", { spentUsd: dollars(now.spent_usd) })}
      </span>
      {wrong && (
        <p role="alert" className="w-full text-xs text-ink2">
          {say("Enter an amount above 0, or leave it empty for no limit.")}
        </p>
      )}
      <div className="flex w-full items-start gap-3">
        <Toggle
          checked={now.mail}
          disabled={disabled}
          onChange={(mail) => void onChange(now.hour, now.limit_usd, mail)}
          aria-labelledby="assistant-plan-mail"
          aria-describedby="assistant-plan-mail-hint"
        />
        <div className="min-w-0">
          <p id="assistant-plan-mail">{say("Show mail with it")}</p>
          <p id="assistant-plan-mail-hint" className="text-xs text-ink3">
            {say(
              "How many conversations are new and how many wait, with the ones that have waited longest for you. Only from accounts the assistant may read.",
            )}
          </p>
        </div>
      </div>
      <p className="w-full text-xs text-ink3">
        {say(
          "PM makes the plan at this time if it is running, and otherwise when you start it. When nothing has changed since the last one, it asks no model.",
        )}
      </p>
    </div>
  );
}

/** Developer mode: the same facts to another model of the assistant's list. */
function Compare() {
  const [rows, setRows] = useState<RouteRow[]>([]);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plans, setPlans] = useState<ComparedPlan[] | null>(null);

  useEffect(() => {
    let here = true;
    routeStatus()
      .then(
        (r) =>
          here && setRows((r.assistant ?? r.background).entries.slice(1).filter((e) => e.model)),
      )
      .catch(() => {});
    return () => {
      here = false;
    };
  }, []);

  async function compare() {
    const { provider, model } = rows[at];
    setBusy(true);
    setError(null);
    try {
      setPlans(await compareDayPlans({ provider, model }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (rows.length === 0)
    return (
      <p className="mt-4 text-xs text-ink3" data-testid="compare-plans">
        {say("Developer mode: put a second model on the assistant's list to compare the two.")}
      </p>
    );
  return (
    <div className="mt-4" data-testid="compare-plans">
      <div className="flex flex-wrap items-center gap-3 text-sm text-ink2">
        <label className="flex items-center gap-2">
          {say("Developer mode: compare with")}
          <Select value={at} disabled={busy} onChange={(e) => setAt(Number(e.target.value))}>
            {rows.map((r, i) => (
              <option key={r.key} value={i}>
                {r.name || r.model}
              </option>
            ))}
          </Select>
        </label>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void compare()}>
          {busy ? say("Asking both…") : say("Compare")}
        </Button>
        <span className="text-xs text-ink3">
          {say("Asks both models, and keeps neither answer.")}
        </span>
      </div>
      {error && (
        <Callout size="md" className="mt-3">
          {error}
        </Callout>
      )}
      {plans && (
        <div className="mt-3 grid gap-4 @[44rem]:grid-cols-2">
          {plans.map((p, i) => (
            <Card key={i} className="min-w-0 p-4">
              <h3 className="font-head text-sm font-semibold text-ink">{shortModel(p.model)}</h3>
              <p className="mb-2 text-xs text-ink3">
                {say("{seconds} seconds{p}", { seconds: Math.round(p.seconds), p: cost(p) })}
              </p>
              {p.lists ? <DayPlan plan={p.lists} /> : <Callout>{p.error}</Callout>}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
