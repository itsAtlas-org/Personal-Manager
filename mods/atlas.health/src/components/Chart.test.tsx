// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The dotted lines: the average of what a chart shows, in the chart, above it and in the table. The figures are the
// invented ones of health/testing.ts: a week looked at on its Thursday.

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { stepsOf, stretchOf } from "../health/days";
import { MOVEMENT } from "../health/figures";
import { ANSWER, TODAY } from "../health/testing";
import { Figures, type Looked } from "./Figures";
import { Bedtimes } from "./LastNight";

const of = stretchOf("week", TODAY);
const LOOK: Looked = {
  answer: ANSWER,
  of,
  steps: stepsOf("week", of),
  months: false,
  today: TODAY,
  as: "chart",
  away: null,
};
const averages = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-average]")].map((line) => ({
    value: Number(line.dataset.average),
    top: line.style.top,
  }));
const movement = (look: Looked) => (
  <Figures
    title="Movement"
    help="health-movement"
    from={MOVEMENT}
    chosen="steps"
    onChoose={() => {}}
    look={look}
  />
);

describe("the average of what is shown", () => {
  it("is a line across the steps, without today's, which are still being counted", () => {
    const { container } = render(movement(LOOK));
    // 10,000 and 5,000. Today's 900 would make it 5,300.
    expect(averages(container)).toEqual([{ value: 7500, top: "25%" }]);
    expect(screen.getByText("Average of a day").nextElementSibling?.textContent).toContain("7,500");
  });

  it("is none of a single day: the line would only repeat the bar", () => {
    const day = stretchOf("day", "2026-03-02");
    const { container } = render(movement({ ...LOOK, of: day, steps: stepsOf("week", day) }));
    expect(averages(container)).toEqual([]);
    // And no piece of it above the chart either.
    expect(container.querySelector("[data-dotted]")).toBeNull();
  });

  it("is named at its end as above the chart", () => {
    render(movement(LOOK));
    expect(screen.getAllByText("7,500").length).toBeGreaterThan(1);
  });

  it("is two lines for the nights: to bed, and up", () => {
    const { container } = render(<Bedtimes look={LOOK} />);
    // 23:30 to 7:00 and 23:45 to 6:45.
    expect(averages(container).map(({ value }) => value)).toEqual([-22.5, 412.5]);
  });

  it("stands under the table", () => {
    render(movement({ ...LOOK, as: "table" }));
    const last = screen.getAllByRole("row").pop();
    expect(last && within(last).getByRole("rowheader").textContent).toBe("Average");
    expect(last?.textContent).toContain("7,500");
  });

  it("is a month's own in a year's nights", () => {
    const year = stretchOf("year", TODAY);
    const sleep = ANSWER.sessions.flatMap((s) =>
      s.kind === "sleep" && !s.nap && s.day === TODAY ? [s] : [],
    )[0];
    const back = 28 * 86_400;
    const answer = {
      ...ANSWER,
      sessions: [
        ...ANSWER.sessions,
        { ...sleep, day: "2026-02-05", start: sleep.start - back, end: sleep.end - back },
      ],
    };
    const { container } = render(
      <Bedtimes look={{ ...LOOK, answer, of: year, steps: stepsOf("year", year), months: true }} />,
    );
    expect(container.querySelectorAll("[data-span]")).toHaveLength(2);
    // Of the three nights, not of the two months.
    expect(averages(container)[0].value).toBe(-20);
  });
});
