// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page holds: everybody PM told of, what is switched on, and what went wrong. People live here as long
// as the page is open and are stored nowhere; what is kept is the switches alone.

import type { RelatedPerson } from "../../../../src/kit/relationData";
import { say } from "../../../../src/kit/lib/words";
import { CODE, PmError, getStored, readEverybody, setStored, type Everybody } from "../lib/pm";
import type { Shown } from "./graph";

export interface Settings extends Shown {
  as: "map" | "list";
}
const DEFAULTS: Settings = { you: true, names: true, as: "map" };

export interface MapState {
  settings: Settings;
  /** Null until PM has answered once. */
  people: readonly RelatedPerson[] | null;
  /** How many contacts nothing says anything of. */
  others: number;
  /** Why the people can't be shown, or not as they are now. */
  problem: { text: string; permission: boolean } | null;
}

/** What was kept, read as anything at all: an older or a later version may have written it. */
export function readSettings(value: unknown): Settings {
  const kept = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const flag = (v: unknown, otherwise: boolean) => (typeof v === "boolean" ? v : otherwise);
  return {
    you: flag(kept.you, DEFAULTS.you),
    names: flag(kept.names, DEFAULTS.names),
    as: kept.as === "list" ? "list" : "map",
  };
}

export type MapStore = ReturnType<typeof createMapStore>;

export function createMapStore(read: () => Promise<Everybody> = readEverybody) {
  let state: MapState = { settings: DEFAULTS, people: null, others: 0, problem: null };
  const listeners = new Set<() => void>();
  const set = (next: Partial<MapState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  let reading = false;
  let again = false;
  /** Ask PM who knows whom. A change while it answers is one more question afterwards, not a second at once. */
  async function refresh(): Promise<void> {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    do {
      again = false;
      try {
        const { people, others } = await read();
        set({ people, others, problem: null });
      } catch (error) {
        const permission = error instanceof PmError && error.code === CODE.permissionOff;
        const text = permission
          ? say(
              "People Map isn't allowed to see who knows whom. You can allow it in PM's Mods tab.",
            )
          : error instanceof Error
            ? error.message
            : say("PM didn't answer.");
        // Nobody stays on a map that may not have them.
        set({ problem: { text, permission }, ...(permission ? { people: null, others: 0 } : {}) });
      }
    } while (again);
    reading = false;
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
        set({ settings: readSettings(await getStored()) });
        readable = true;
      } catch {
        // The switches are at their first setting, and stay so for the next time.
      }
      await refresh();
    },
    change(next: Partial<Settings>): void {
      const settings = { ...state.settings, ...next };
      set({ settings });
      // One write after the other. A switch that couldn't be kept is still on for now.
      if (readable) writing = writing.then(() => setStored(settings)).catch(() => {});
    },
    /** When what was changed is kept. */
    idle: () => writing,
  };
}
