// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page holds: the days it shows, what PM said of them, how it is looked at, and what went wrong. The figures
// live here as long as the page is open and are stored nowhere; what is kept is how it is looked at alone.

import type { HealthAnswer } from "../../../../src/kit/healthData";
import { say } from "../../../../src/kit/lib/words";
import { CODE, PmError, getStored, readHealth, setStored } from "../lib/pm";
import { addDays, dayOf, movedBy, stretchOf, type Span, type Stretch } from "./days";
import { BODY, hasAnything, MOVEMENT, type Body, type Movement } from "./figures";
import { DAYS_NEEDED, dayToShow } from "./usual";

export interface Settings {
  span: Span;
  as: "chart" | "table";
  movement: Movement;
  body: Body;
}
const DEFAULTS: Settings = {
  span: "day",
  as: "chart",
  movement: "steps",
  body: "resting_heart_rate",
};

export interface HealthState {
  settings: Settings;
  today: string;
  /** The days that are on the page. */
  shown: Stretch;
  /** What PM said, and of which days: of them and of the same time before. Null until it has; the one before while it
   *  answers. */
  answer: { span: Span; of: Stretch; said: HealthAnswer } | null;
  /** Why the figures can't be shown, or not as they are now. */
  problem: { text: string; permission: boolean } | null;
}

/** What was kept, read as anything at all: an older or a later version may have written it. */
export function readSettings(value: unknown): Settings {
  const kept = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const one = <T extends string>(v: unknown, of: readonly T[], otherwise: T): T =>
    of.find((each) => each === v) ?? otherwise;
  return {
    span: one(kept.span, ["day", "week", "month", "year"], DEFAULTS.span),
    as: one(kept.as, ["chart", "table"], DEFAULTS.as),
    movement: one(kept.movement, MOVEMENT, DEFAULTS.movement),
    body: one(kept.body, BODY, DEFAULTS.body),
  };
}

export type HealthStore = ReturnType<typeof createHealthStore>;

export function createHealthStore(
  read: (from: string, to: string) => Promise<HealthAnswer> = readHealth,
  now: () => Date = () => new Date(),
) {
  const today = dayOf(now());
  let state: HealthState = {
    settings: DEFAULTS,
    today,
    shown: stretchOf(DEFAULTS.span, today),
    answer: null,
    problem: null,
  };
  const listeners = new Set<() => void>();
  const set = (next: Partial<HealthState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  /** Nobody has said which day they want to see yet. */
  let opening = true;
  let reading = false;
  let again = false;
  /** From where on PM is asked: as many days as the page shows once more before them, and for a day all that says
   *  what is usual. */
  const askedFrom = (span: Span, shown: Stretch) =>
    span === "day" ? addDays(shown.from, -DAYS_NEEDED) : movedBy(span, shown, -1).from;

  /** Ask PM about the days on the page, and those before them. Something that changes while it answers is one more
   *  question afterwards, not a second at once. */
  async function refresh(): Promise<void> {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    do {
      again = false;
      const { shown, settings } = state;
      try {
        const said = await read(askedFrom(settings.span, shown), shown.to);
        // Before the watch has handed anything over, a morning begins with the day before.
        if (opening && settings.span === "day" && said.last !== null && !hasAnything(said, shown)) {
          opening = false;
          const day = dayToShow([said.last], state.today);
          if (day !== shown.from && shown === state.shown) {
            set({ shown: stretchOf("day", day) });
            again = true;
            continue;
          }
        }
        set({
          today: dayOf(now()),
          answer: { span: settings.span, of: shown, said },
          problem: null,
        });
      } catch (error) {
        const permission = error instanceof PmError && error.code === CODE.permissionOff;
        const text = permission
          ? say("Health isn't allowed to see your figures. You can allow it in PM's Mods tab.")
          : error instanceof Error
            ? error.message
            : say("PM didn't answer.");
        // Nothing stays on a page that may not have it.
        set({ problem: { text, permission }, ...(permission ? { answer: null } : {}) });
      }
    } while (again);
    reading = false;
  }

  function show(shown: Stretch): void {
    opening = false;
    if (shown.from === state.shown.from && shown.to === state.shown.to) return;
    set({ shown });
    void refresh();
  }

  let writing: Promise<void> = Promise.resolve();
  let readable = false;
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    refresh,
    async start(): Promise<void> {
      try {
        const settings = readSettings(await getStored());
        set({ settings, shown: stretchOf(settings.span, state.today) });
        readable = true;
      } catch {
        // It is looked at as at first, and is again the next time.
      }
      await refresh();
    },
    /** One week, month or year on, or back for less than 0. */
    move: (by: number) => show(movedBy(state.settings.span, state.shown, by)),
    goTo: (day: string) => show(stretchOf(state.settings.span, day)),
    change(next: Partial<Settings>): void {
      const settings = { ...state.settings, ...next };
      const { shown, today } = state;
      set({ settings });
      if (next.span !== undefined) {
        // A year back to a week is the week of today where that is in it, and else its last one.
        const inIt = today >= shown.from && today < shown.to;
        show(stretchOf(next.span, inIt ? today : addDays(shown.to, -1)));
      }
      // One write after the other. What couldn't be kept still holds for now.
      if (readable) writing = writing.then(() => setStored(settings)).catch(() => {});
    },
    /** When what was changed is kept. */
    idle: () => writing,
  };
}
