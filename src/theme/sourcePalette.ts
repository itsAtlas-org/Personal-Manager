// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The unified calendar view (card 8) colours each source (calendar) categorically: one distinct hue per
// calendar, which a look's scheme (one accent, one hot colour, tinted neutrals) cannot express. The hues
// are the same six in every look, at the strength that suits it, less any that the scheme's own accent is
// near: the accent stays reserved for chrome (today / now / active view), so a source is never confusable
// with "now". Everything else around an event (card, border, rules, tints) still uses tokens.
//
// DOCUMENTED EXCEPTION to the "no hex literals" rule for the colour-blind set below — the sibling of the
// Document Map mod's `palette.ts`.

import { lchHex, oklabLCH } from "./oklab";
import { SCHEMES } from "../kit/design/looks";
import { ACCENTS, type System } from "./profiles";

/** The hues a calendar can have, most different first. */
const SOURCE_HUES: readonly number[] = [255, 160, 300, 70, 200, 5];
/** PM's own overlays, each in the gap between two of those. */
const MILESTONE_HUE = 332;
const PINBOARD_HUE = 38;
const TASK_HUE = 118;
/** And birthdays, in a narrower gap, so they are lighter as well. */
const BIRTHDAY_HUE = 228;
const BIRTHDAY_LIGHTNESS = 0.76;
/** One lightness that carries on a light ground and on a dark one. */
const LIGHTNESS = 0.68;
/** How strong the hues are in each look: quiet beside a strip bay, loud beside colour blocks. */
const CHROMA: Record<System, number> = {
  daybook: 0.11,
  front: 0.13,
  strip: 0.1,
  sky: 0.12,
  plain: 0.11,
  poster: 0.15,
  margin: 0.12,
};
/** Nearer than this to the accent and a source would read as chrome. */
const NEAR_ACCENT = 22;
/** Below this the accent is a grey, and no hue is near it. */
const GREY = 0.04;

const hueOf = (system: System, hue: number): string => lchHex([LIGHTNESS, CHROMA[system], hue]);

// Colour-blind-safe (Okabe–Ito) source hues, used when the colour-blind axis is on in place of the
// accent-derived set. System/accent-independent — under the axis, CVD distinctness matters more than
// re-tinting with the accent. Six mutually distinguishable chromatic hues that read on both the light
// and dark --bg (Okabe–Ito's yellow is dropped, being invisible in light mode).
const CVD_SOURCES: readonly string[] = [
  "#56b4e9",
  "#e69f00",
  "#009e73",
  "#0072b2",
  "#d55e00",
  "#cc79a7",
];
// PM's own four beside them: the colours that stay furthest from those six and from each other, seen as
// they are and with the two common kinds of colour blindness (palettes.test.ts measures it).
const CVD_OWN = {
  milestone: "#4433ff",
  pinboard: "#775555",
  task: "#5588ff",
  birthday: "#22ddaa",
} as const;

/** The categorical source hues for a System: the six above less the ones near the `accent` scheme's own
 *  accent, which is reserved for chrome. When the colour-blind axis is on, the CVD-safe set above replaces
 *  all of it. */
export function sourcePalette(system: System, accent: string, colorblind = false): string[] {
  if (colorblind) return [...CVD_SOURCES];
  const scheme = SCHEMES[system][accent] ?? SCHEMES[system][ACCENTS[system][0]];
  const [, chroma, accentHue] = scheme.light.accent;
  const near = (hue: number) =>
    chroma > GREY && Math.abs(((hue - accentHue + 540) % 360) - 180) < NEAR_ACCENT;
  return SOURCE_HUES.filter((hue) => !near(hue)).map((hue) => hueOf(system, hue));
}

/** A stable, collision-free colour for each calendar id: sort the ids deterministically and walk the
 *  palette (`palette[i % len]`), so with the usual handful of calendars every source gets a distinct
 *  hue. Assignment is a pure function of the *set* of ids — it only shifts when a calendar is
 *  connected/removed, never on a list re-sort or render — and every surface that builds the map from
 *  the same calendar list (the view, and later the focus agenda) resolves the same calendar to the
 *  same hue. Switching System keeps each calendar's slot; only the hue it resolves to changes. */
export function sourceColors(
  calendarIds: string[],
  system: System,
  accent: string,
  colorblind = false,
): Map<string, string> {
  const palette = sourcePalette(system, accent, colorblind);
  const ordered = [...new Set(calendarIds)].sort();
  const map = new Map<string, string>();
  ordered.forEach((id, i) => map.set(id, palette[i % palette.length]));
  return map;
}

/** The stable slot index for each calendar id — the SAME sorted-slot assignment {@link sourceColors}
 *  uses, exposed so a surface can pick a redundant SHAPE per source that tracks its colour (the
 *  colour-blind axis, so a source is distinguishable without relying on hue). Pure function of the id
 *  SET, like sourceColors, so the shape only shifts when a calendar is connected/removed. Overlays
 *  (milestones/pinboard) aren't calendars, so they're absent here and fall back to the plain circle. */
export function sourceShapeIndex(calendarIds: string[]): Map<string, number> {
  const ordered = [...new Set(calendarIds)].sort();
  const map = new Map<string, number>();
  ordered.forEach((id, i) => map.set(id, i));
  return map;
}

/** The distinct hue for project-milestone events on the calendar (card 7 overlay): never a source's
 *  hue, so an overlay is never taken for a calendar. */
export function milestoneColor(system: System, colorblind = false): string {
  return colorblind ? CVD_OWN.milestone : hueOf(system, MILESTONE_HUE);
}

/** The distinct hue for the pinboard overlay (freeform timeline entries), by the same rule, and apart
 *  from the milestones' so the two overlays never blur together. */
export function pinboardColor(system: System, colorblind = false): string {
  return colorblind ? CVD_OWN.pinboard : hueOf(system, PINBOARD_HUE);
}

/** The distinct hue for the tasks overlay (PA-1), by the same rule. Not a status colour either: a
 *  task's lateness is said by its chip's tone, never by this hue. */
export function taskColor(system: System, colorblind = false): string {
  return colorblind ? CVD_OWN.task : hueOf(system, TASK_HUE);
}

/** The distinct hue for birthdays (#1722), whoever keeps them, by the same rule. */
export function birthdayColor(system: System, colorblind = false): string {
  return colorblind ? CVD_OWN.birthday : lchHex([BIRTHDAY_LIGHTNESS, CHROMA[system], BIRTHDAY_HUE]);
}

/** How far apart two hues are to the eye (distance in OKLab). */
function hueDistance(a: string, b: string): number {
  const [p, q] = [a, b].map((hex) => {
    const { L, C, H } = oklabLCH(hex);
    const rad = (H * Math.PI) / 180;
    return [L, C * Math.cos(rad), C * Math.sin(rad)];
  });
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Nearer than this and a mod's hue would pass for one of PM's own overlays at a dot's size: it drops
 *  the source hues that all but repeat one and leaves at least three in every System. */
const TOO_CLOSE = 0.055;

/** A place for `id` that is the same at every start (FNV-1a). */
function placeOf(id: string, places: number): number {
  let h = 0x811c9dc5;
  for (const c of id) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193);
  return (h >>> 0) % places;
}

/** A colour for each mod that puts dates on the Calendar (its source id, `mod:<id>`), from the same
 *  hues as the calendars less the ones too near PM's own overlays. Its place comes from its id, so it
 *  is the same at every start and in every window whatever else is installed, unless another mod has
 *  the place already or one of `calendars` has the hue: then the next free one. With none free it
 *  shares a calendar's, and only when the mods have every hue is one used by two of them; each entry
 *  ends with its mod's name, so a shared hue doesn't pass it off as an event. Only synced (`selected`)
 *  calendars count, as no other draws anything; hidden ones do, or a tick would recolour the mods. */
export function modColors(
  sources: string[],
  calendars: readonly { id: string; selected: boolean }[],
  system: System,
  accent: string,
  colorblind = false,
): Map<string, string> {
  const slots = sourceColors(
    calendars.map((c) => c.id),
    system,
    accent,
    colorblind,
  );
  const synced = new Set(calendars.filter((c) => c.selected).map((c) => slots.get(c.id)));
  const own = [milestoneColor, pinboardColor, taskColor, birthdayColor].map((of) =>
    of(system, colorblind),
  );
  const palette = sourcePalette(system, accent, colorblind).filter((hue) =>
    own.every((o) => hueDistance(hue, o) >= TOO_CLOSE),
  );
  const map = new Map<string, string>();
  let taken = new Set<string>();
  for (const id of [...new Set(sources)].sort()) {
    if (taken.size === palette.length) taken = new Set();
    const at = placeOf(id, palette.length);
    const left = [...palette.slice(at), ...palette.slice(0, at)].filter((hue) => !taken.has(hue));
    const hue = left.find((h) => !synced.has(h)) ?? left[0];
    taken.add(hue);
    map.set(id, hue);
  }
  return map;
}
