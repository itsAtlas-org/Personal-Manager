// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One figure along days or months: bars for what is counted, a line for what is measured, and spans from one time of
// day to another. Above it stands what the place under the pointer says, or the whole of it. Every place is as wide as its share of the chart, so there is
// nothing small to hit, and the arrow keys go along it.

import { useState, type ReactNode } from "react";
import { say } from "../../../../src/kit/lib/words";
import { formatNumber } from "../../../../src/kit/lib/format";
import type { Step } from "../health/days";
import { scaleOf } from "../health/figures";
import { colourOf, washOf, type Area } from "../health/palette";

export interface Place {
  step: Step;
  /** In the unit of the chart's lines; null for nothing known. Of a span, where it ends. */
  value: number | null;
  /** Where a span begins. */
  from?: number;
  /** A bar in parts, from its bottom up, each with its share and its colour. */
  parts?: readonly { key: string; share: number; colour: string }[];
  /** What it says of itself, without the day. */
  says: ReactNode;
}

/** Room for every label: the days of a month take turns. */
const everyNth = (n: number): number => (n <= 14 ? 1 : 5);

export function Chart({
  name,
  kind,
  places,
  whole,
  lines: rows = 2,
  scale,
  wordy = false,
  area,
  band = null,
  averages = [],
  focus,
}: {
  name: string;
  kind: "bars" | "line" | "spans";
  area: Area;
  places: readonly Place[];
  /** What the page says while nothing is pointed at. */
  whole: ReactNode;
  /** How many lines of text it says at most, so that nothing moves while it is pointed at. */
  lines?: 2 | 3;
  /** The lines, where they aren't worked out of the values: of spans from the top down. And what each is called. */
  scale?: { at: readonly number[]; text: (line: number) => string };
  /** The lines have words beside them, which need more room than numbers. */
  wordy?: boolean;
  /** What is usual, as a band behind it all, in the unit of the lines. */
  band?: { from: number; to: number } | null;
  /** The average of what the chart shows, in the unit of the lines: a dotted line each, with what it is called at
   *  its end. Of one place alone there is none. */
  averages?: readonly { value: number; text: string }[];
  /** The day the page is about: the others step back behind it. */
  focus?: string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const known = places.flatMap(({ value }, i) => (value === null ? [] : [{ i, value }]));
  const lines =
    scale?.at ??
    scaleOf([...known.map(({ value }) => value), ...(band ? [band.from, band.to] : [])], {
      zero: kind === "bars",
    });
  const [bottom, top] = [lines[0], lines[lines.length - 1]];
  const share = (value: number) => ((value - bottom) / (top - bottom)) * 100;
  /** How far up a value stands. Time goes down a chart of spans. */
  const height = (value: number) => (kind === "spans" ? 100 - share(value) : share(value));
  const colour = colourOf(area);
  const dotted = known.length < 2 ? [] : averages;
  const widest = dotted.reduce((w, { text }) => (text.length > w.length ? text : w), "");
  const back = (day: string, i: number) =>
    focus !== undefined && day !== focus && at !== i ? 0.45 : undefined;
  const pointed = at === null ? undefined : places[at];
  const nth = everyNth(places.length);

  const go = (key: string): number | null | undefined => {
    const last = places.length - 1;
    if (key === "ArrowRight") return at === null ? 0 : Math.min(last, at + 1);
    if (key === "ArrowLeft") return at === null ? last : Math.max(0, at - 1);
    if (key === "Home") return 0;
    if (key === "End") return last;
    if (key === "Escape") return null;
    return undefined;
  };

  const lineOfAverages = dotted.map(({ value }, i) => (
              <div
                key={i}
                aria-hidden
                data-average={value}
                // On a strip of the card's own colour: over a pale bar the dots alone would be lost.
                className="pointer-events-none absolute inset-x-0 -translate-y-1/2 bg-surface py-[1.5px]"
                style={{ top: `${100 - height(value)}%` }}
              >
                <div className="border-t-2 border-dotted border-ink" />
              </div>
            ));

  return (
    <div className="group/chart space-y-2" data-dotted={dotted.length > 0 || undefined}>
      <div
        aria-live="polite"
        className={`text-sm text-ink2 ${rows === 3 ? "min-h-14" : "min-h-10"}`}
      >
        {pointed ? (
          <>
            <p className="text-xs text-ink3">{pointed.step.name}</p>
            <div>{pointed.value === null ? say("Nothing known") : pointed.says}</div>
          </>
        ) : (
          whole
        )}
      </div>
      <div
        role="group"
        tabIndex={0}
        aria-label={say("{name}, a chart. The arrow keys go along it.", { name })}
        className="flex gap-2 rounded-sm"
        onKeyDown={(e) => {
          const next = go(e.key);
          if (next === undefined) return;
          e.preventDefault();
          setAt(next);
        }}
        onBlur={() => setAt(null)}
        onPointerLeave={() => setAt(null)}
      >
        <div
          aria-hidden
          className={`relative h-44 shrink-0 text-right text-xs text-ink3 ${wordy ? "w-16" : "w-10 font-num"}`}
        >
          {lines.map((line) => (
            <span
              key={line}
              className={`absolute right-0 -translate-y-1/2 ${wordy ? "max-w-full truncate leading-tight" : "leading-none"}`}
              style={{ top: `${100 - height(line)}%` }}
            >
              {scale ? scale.text(line) : formatNumber(line)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-44">
            {band && (
              <div
                aria-hidden
                data-band
                className="absolute inset-x-0 min-h-1"
                style={{
                  top: `${100 - height(band.to)}%`,
                  height: `${height(band.to) - height(band.from)}%`,
                  background: washOf(area, 14),
                }}
              />
            )}
            {lines.map((line) => (
              <div
                key={line}
                aria-hidden
                className="absolute inset-x-0 border-t border-rule"
                style={{ top: `${100 - height(line)}%` }}
              />
            ))}
            {/* Under the line, which runs close to its average and would be hidden by it. */}
            {kind === "line" && lineOfAverages}
            {kind === "line" && <Line places={places} height={height} at={at} colour={colour} />}
            <div className="absolute inset-0 flex items-stretch">
              {places.map(({ step, value, from, parts }, i) => (
                <div
                  key={step.from}
                  data-place={step.from}
                  className={`relative flex min-w-0 flex-1 flex-col items-center justify-end ${at === i ? "bg-ink/10" : ""}`}
                  onPointerEnter={() => setAt(i)}
                  onPointerDown={() => setAt(i)}
                >
                  {kind === "spans" && value !== null && from !== undefined && (
                    <div
                      data-span={step.from}
                      className="absolute w-[50%] max-w-4 rounded-full"
                      style={{
                        top: `${share(from)}%`,
                        height: `${share(value) - share(from)}%`,
                        background: colour,
                        opacity: back(step.from, i),
                      }}
                    />
                  )}
                  {kind === "bars" && value !== null && value > 0 && (
                    <div
                      data-bar={step.from}
                      className="flex min-h-[2px] w-[70%] max-w-8 flex-col-reverse gap-[2px] overflow-hidden rounded-t-[4px]"
                      style={{ height: `${height(value)}%`, opacity: back(step.from, i) }}
                    >
                      {(parts ?? [{ key: "all", share: 1, colour }])
                        .filter(({ share }) => share > 0)
                        .map(({ key, share, colour }) => (
                          <div key={key} style={{ flex: `${share} 1 0%`, background: colour }} />
                        ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
            {kind !== "line" && lineOfAverages}
          </div>
          <Trips places={places} />
          <div aria-hidden className="mt-1 flex text-xs text-ink3">
            {places.map(({ step }, i) => (
              <span
                key={step.from}
                className="flex min-w-0 flex-1 justify-center overflow-visible whitespace-nowrap"
              >
                {(i + 1) % nth === 0 || i === 0 ? step.short : ""}
              </span>
            ))}
          </div>
        </div>
        {dotted.length > 0 && (
          <div
            aria-hidden
            className="relative h-44 shrink-0 whitespace-nowrap font-num text-xs font-medium text-ink"
          >
            <span className="invisible">{widest}</span>
            {dotted.map(({ value, text }, i) => (
              <span
                key={i}
                className="absolute left-0 -translate-y-1/2 leading-none"
                style={{ top: `${100 - height(value)}%` }}
              >
                {text}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Under the days that were spent away, one line for each trip, with its name where there is room for it. The day that
 *  is pointed at says the town (`Step.name`), so nothing here is read out. */
function Trips({ places }: { places: readonly Place[] }) {
  const trips: { name: string; at: number; days: number }[] = [];
  places.forEach(({ step: { away } }, i) => {
    const last = trips[trips.length - 1] as (typeof trips)[number] | undefined;
    if (away === undefined) return;
    if (last?.name === away && last.at + last.days === i) last.days += 1;
    else trips.push({ name: away, at: i, days: 1 });
  });
  if (trips.length === 0) return null;
  const part = (n: number) => `${(n / places.length) * 100}%`;
  return (
    <div aria-hidden className="relative mt-1 h-5">
      {trips.map(({ name, at, days }) => (
        <div
          key={at}
          data-trip={name}
          className="absolute inset-y-0 px-px"
          style={{ left: part(at), width: part(days) }}
        >
          <div
            title={name}
            className="h-full overflow-hidden text-ellipsis whitespace-nowrap rounded-[4px] border-l-[3px] px-1 text-[0.6875rem] leading-5 text-ink"
            style={{ borderColor: colourOf("away"), background: washOf("away", 20) }}
          >
            {days * 24 >= places.length ? name : null}
          </div>
        </div>
      ))}
    </div>
  );
}

/** What the dotted line of a chart is called, above it, with a piece of it where the chart has one. */
export const Dotted = ({ children }: { children: string }) => (
  <p className="flex items-center gap-1.5 text-xs text-ink3">
    <span
      aria-hidden
      className="hidden w-4 shrink-0 group-data-[dotted]/chart:block border-t-2 border-dotted border-ink"
    />
    {children}
  </p>
);

/** From one known value to the next, with a dot on each: what lies between two dots wasn't measured. */
function Line({
  places,
  height,
  at,
  colour,
}: {
  places: readonly Place[];
  height: (value: number) => number;
  at: number | null;
  colour: string;
}) {
  const dots = places.flatMap(({ step, value }, i) =>
    value === null
      ? []
      : [{ i, day: step.from, x: ((i + 0.5) / places.length) * 100, y: 100 - height(value) }],
  );
  return (
    <div aria-hidden className="absolute inset-0">
      <svg
        className="absolute inset-0 h-full w-full overflow-visible"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <polyline
          points={dots.map(({ x, y }) => `${x},${y}`).join(" ")}
          fill="none"
          stroke={colour}
          strokeWidth={2}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {dots.map(({ i, day, x, y }) => (
        <span
          key={day}
          data-dot={day}
          className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface ${at === i ? "size-3" : "size-2"}`}
          style={{ left: `${x}%`, top: `${y}%`, background: colour }}
        />
      ))}
    </div>
  );
}
