// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How far the assistant is with the day's plan: what it is at, a bar, and how long the last one took. A model
// doesn't say how far it is, so while it writes the bar goes by that time, ever slower towards the end, and
// is only full once the plan is there. The first look goes through the projects one by one, and those are
// counted.

import { useEffect, useState } from "react";
import type { Planning } from "../lib/types";
import { planningShare } from "../lib/planning";
import { projectName } from "../lib/projectName";
import { Progress } from "./ui";
import { say, sayCount } from "../kit/lib/words";

function doing({ step, number, of, project }: Planning): string {
  if (step === "reading") return say("Reading your tasks, calendar and projects…");
  if (step === "writing") return say("Writing your plan…");
  return project
    ? say("Going through your projects, {number} of {of}: {project}", {
        number,
        of,
        project: projectName(project),
      })
    : say("Going through your projects, {number} of {of}", { number, of });
}

export function PlanningBar({
  planning,
  className = "",
}: {
  planning: Planning;
  className?: string;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(tick);
  }, []);
  const text = doing(planning);
  const usual = planning.step === "writing" ? planning.usual_seconds : null;
  return (
    <div className={`text-xs text-ink3 ${className}`}>
      <p role="status" className="mb-1.5 [overflow-wrap:anywhere]">
        {text}
        {usual ? ` ${lasts(usual)}` : ""}
      </p>
      <Progress
        value={planningShare(planning, now)}
        label={say("Planning your day")}
        valueText={text}
      />
    </div>
  );
}

function lasts(seconds: number): string {
  return seconds < 90
    ? sayCount(seconds, "The last one took {n} second.", "The last one took {n} seconds.")
    : sayCount(
        Math.round(seconds / 60),
        "The last one took {n} minute.",
        "The last one took {n} minutes.",
      );
}
