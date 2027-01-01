// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Health tab draws: a small line, a ring, a night along the clock, and the chart of one figure. The
// colours are the laptop's (mods/atlas.health/src/health/palette.ts): one for each area, and one violet in three
// steps for the stages of sleep. A colour never stands alone, and none of them means good or bad.
import { BR, d, rgba, sp } from "./look.js";
import { scaleOf } from "./figures.js";

const COLOURS = {
  light: {
    sleep: "#6a4ce2",
    movement: "#0f9d76",
    body: "#2a7fd4",
    deep: "#4a2fb8",
    light: "#7d60ea",
    rem: "#b09df5",
  },
  dark: {
    sleep: "#9a86f5",
    movement: "#1fa985",
    body: "#4a97ea",
    deep: "#7455e0",
    light: "#a08cf6",
    rem: "#d0c6fc",
  },
};
export const colour = (L, name) => COLOURS[L.mode][name];
/** The same colour as a wash behind something. */
export const wash = (L, name, much = 0.2) => rgba(colour(L, name), much);

/** Above, below or inside the usual range. */
export const mark = (L, area, place) =>
  `<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" style="flex: none; color: ${place === "inside" ? L.fc.ink3 : colour(L, area)}"><path fill="currentColor" d="${{ above: "M6 1.500 11 10H1z", below: "M6 10.500 11 2H1z", inside: "M6 3.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z" }[place]}"/></svg>`;

const line = (points, c, w) =>
  `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" style="position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible"><polyline points="${points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ")}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
const dotAt = (L, x, y, c, z = 8) =>
  sp(
    `position: absolute; left: ${x}%; top: ${y}%; width: ${z}px; height: ${z}px; margin: ${-z / 2 - 2}px; border: 2px solid ${L.fc.bg}; border-radius: 99px; background: ${c}`,
  );

/** The last days as a small line over the usual range. Only for the eye: the words beside it say the rest. */
export function small(L, area, values, usual) {
  const known = values.flatMap((v, i) => (v === null ? [] : [[i, v]]));
  const all = [...known.map(([, v]) => v), ...(usual ? [usual.from, usual.to] : [])];
  if (!known.length) return "";
  const [low, high] = [Math.min(...all), Math.max(...all)];
  const wide = Math.max(high - low, Math.abs(high) * 0.01, 0.1);
  const y = (v) => 50 - ((v - (low + high) / 2) / wide) * 80;
  const x = (i) => (i / (values.length - 1)) * 100;
  const at = known.map(([i, v]) => [x(i), y(v)]);
  return d(
    "position: relative; height: 30px; margin: 6px 6px 2px 2px",
    (usual
      ? d(
          `position: absolute; left: -2px; right: -4px; top: ${y(usual.to)}%; height: ${y(usual.from) - y(usual.to)}%; min-height: 3px; border-radius: 3px; background: ${wash(L, area)}`,
        )
      : "") +
      line(at, colour(L, area), 1.75) +
      dotAt(L, ...at.at(-1), colour(L, area)),
    'aria-hidden="true"',
  );
}

/** A ring that is full at `share` 1. */
export const ring = (L, area, share, inner) => {
  const long = 2 * Math.PI * 52;
  const arc = (c, much) =>
    `<circle cx="60" cy="60" r="52" fill="none" stroke="${c}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${much * long} ${long}" transform="rotate(-90 60 60)"/>`;
  return d(
    "position: relative; width: 124px; height: 124px",
    `<svg viewBox="0 0 120 120" aria-hidden="true" style="width: 100%; height: 100%; display: block"><circle cx="60" cy="60" r="52" fill="none" stroke="${wash(L, area, 0.22)}" stroke-width="11"/>${share > 0 ? arc(colour(L, area), Math.min(share, 1)) : ""}</svg>` +
      d(
        "position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center",
        inner,
      ),
  );
};
/** How much of it, as a line. */
export const bar = (L, c, track, share, at = null) =>
  d(
    `position: relative; height: 8px; border-radius: 9px; background: ${track}`,
    d(
      `height: 100%; width: ${Math.min(100, Math.max(share * 100, 1))}%; border-radius: 9px; background: ${c}`,
    ) +
      (at === null
        ? ""
        : d(
            `position: absolute; top: -3px; bottom: -3px; left: calc(${Math.min(at, 1) * 100}% - 1.5px); width: 3px; border-radius: 9px; background: ${L.fc.ink}; box-shadow: 0 0 0 1.5px ${L.fc.bg}`,
          )),
    'aria-hidden="true"',
  );

/** The lines of a clock that holds all of it, in minutes: one every two hours, or every four where it is long. */
export function hours(first, last) {
  const every = last - first > 840 ? 240 : 120;
  const lines = [Math.floor(first / every) * every];
  while (lines.at(-1) < last) lines.push(lines.at(-1) + every);
  return lines;
}
/** From going to bed to getting up, over the usual night. */
export function night(L, bed, usual, clock) {
  const lines = hours(
    Math.min(bed.from, usual?.from ?? bed.from),
    Math.max(bed.to, usual?.to ?? bed.to),
  );
  const [first, last] = [lines[0], lines.at(-1)];
  const at = (m) => ((m - first) / (last - first)) * 100;
  const span = (b, y, c) =>
    d(
      `position: absolute; top: ${y}px; bottom: ${y}px; left: ${at(b.from)}%; width: ${at(b.to) - at(b.from)}%; border-radius: 9px; background: ${c}`,
    );
  return d(
    "margin: 0 15px",
    d(
      "position: relative; height: 32px",
      lines
        .map((m) =>
          d(
            `position: absolute; top: 0; bottom: 0; left: ${at(m)}%; width: 1px; background: ${rgba(L.fc.ink, 0.12)}`,
          ),
        )
        .join("") +
        (usual ? span(usual, 0, wash(L, "sleep", 0.24)) : "") +
        span(bed, 9, colour(L, "sleep")),
    ) +
      d(
        `position: relative; height: 18px; font-size: 11px; line-height: 18px; color: ${L.fc.ink3}; font-variant-numeric: tabular-nums`,
        lines
          .map((m) =>
            sp(
              `position: absolute; left: ${at(m)}%; transform: translateX(-50%)`,
              clock(m).slice(0, lines.length > 5 ? 2 : 5),
            ),
          )
          .join(""),
      ),
    'aria-hidden="true"',
  );
}

const HIGH = 168;
/**
 * One figure along its days. `places`: `{short, name, value, from, says}`, `from` only for spans of time; `means`:
 * the dotted lines, `{value, text}`; `go` says what a press on a place does. A bar begins at 0, a line anywhere, and
 * a span of time runs down the clock.
 */
export function chart(L, { kind, area, places, usual, means, text, picked, go, scale }) {
  const c = L.fc;
  const known = places.filter((x) => x.value !== null);
  const down = kind === "spans";
  const all = [
    ...known.flatMap((x) => (down ? [x.from, x.value] : [x.value])),
    ...(usual ? [usual.from, usual.to] : []),
  ];
  const lines = scale ?? scaleOf(all, kind === "bars");
  const [first, last] = [lines[0], lines.at(-1)];
  const y = (v) => {
    const at = ((v - first) / (last - first)) * 100;
    return down ? at : 100 - at;
  };
  const wide = 100 / places.length;
  const x = (i) => (i + 0.5) * wide;
  const own = colour(L, area);
  const soft = (i) => (picked === null || picked === i ? 1 : 0.45);
  const block = (v, i) => {
    const [top, end] = down ? [y(v.from), y(v.value)] : [y(v.value), 100];
    return d(
      `position: absolute; left: ${x(i) - wide * 0.33}%; width: ${wide * 0.66}%; top: ${top}%; height: ${Math.max(end - top, 1)}%; border-radius: ${down ? "9px" : "4px 4px 0 0"}; background: ${own}; opacity: ${soft(i)}`,
    );
  };
  const drawn =
    kind === "line"
      ? line(
          places.flatMap((v, i) => (v.value === null ? [] : [[x(i), y(v.value)]])),
          own,
          2,
        ) +
        places
          .map((v, i) =>
            v.value === null ? "" : dotAt(L, x(i), y(v.value), own, picked === i ? 12 : 7),
          )
          .join("")
      : places.map((v, i) => (v.value === null ? "" : block(v, i))).join("");
  // On a thin strip of the card's own colour, so that it is seen on the bars too.
  const dotted = (m) =>
    d(
      `position: absolute; left: 0; right: -4px; top: calc(${y(m.value)}% - 2px); height: 4px; background: ${rgba(c.bg, 0.75)}; display: flex; align-items: center`,
      d(`flex: 1; border-top: 2px dotted ${c.ink}`),
    );
  const quiet = `font-size: 11px; line-height: 14px; color: ${c.ink3}; font-variant-numeric: tabular-nums; white-space: nowrap`;
  return d(
    "display: flex; margin-top: 12px",
    d(
      `position: relative; flex: none; width: 38px; height: ${HIGH}px; ${quiet}`,
      lines
        .map((v) => sp(`position: absolute; right: 7px; top: calc(${y(v)}% - 7px)`, text(v)))
        .join(""),
      'aria-hidden="true"',
    ) +
      d(
        "flex: 1; min-width: 0",
        d(
          `position: relative; height: ${HIGH}px`,
          d(
            "position: absolute; inset: 0",
            lines
              .map((v) =>
                d(
                  `position: absolute; left: 0; right: 0; top: ${y(v)}%; height: 1px; background: ${rgba(c.ink, 0.1)}`,
                ),
              )
              .join("") +
              (usual
                ? d(
                    `position: absolute; left: 0; right: 0; top: ${y(usual.to)}%; height: ${y(usual.from) - y(usual.to)}%; min-height: 3px; background: ${wash(L, area, 0.18)}`,
                  )
                : "") +
              drawn +
              means.map(dotted).join(""),
            'aria-hidden="true"',
          ) +
            places
              .map(
                (v, i) =>
                  `<button type="button" data-go="${go}:${i}" aria-pressed="${picked === i}" aria-label="${v.name}: ${v.says ?? "nothing known"}" style="${BR}; position: absolute; top: 0; bottom: 0; left: ${i * wide}%; width: ${wide}%"></button>`,
              )
              .join(""),
        ) +
          d(
            `position: relative; height: 18px; margin-top: 4px; ${quiet}`,
            places
              .map((v, i) =>
                sp(
                  `position: absolute; left: ${x(i)}%; transform: translateX(-50%)${picked === i ? `; font-weight: 700; color: ${c.ink}` : ""}`,
                  v.short,
                ),
              )
              .join(""),
            'aria-hidden="true"',
          ),
      ) +
      d(
        `position: relative; flex: none; width: ${means.length ? 46 : 8}px; height: ${HIGH}px; font-size: 12px; line-height: 16px; font-weight: 700; color: ${c.ink}; font-variant-numeric: tabular-nums; white-space: nowrap`,
        means
          .map((m) =>
            sp(`position: absolute; left: 7px; top: calc(${y(m.value)}% - 8px)`, m.short ?? m.text),
          )
          .join(""),
        'aria-hidden="true"',
      ),
  );
}
