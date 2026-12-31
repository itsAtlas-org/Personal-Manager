// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Go through all settings": the pages of Settings one after the other, a section at a time, with the same
// controls as always. What it goes past is the registry, so a page or a section added there is in it. This
// is the order and the memory of it; SettingsWalk.tsx draws it, and SettingsView shows the pages.

import {
  RESET_SECTION,
  SETTINGS_GROUPS,
  SETTINGS_TABS,
  visibleGroups,
  type SettingsFeatures,
  type SettingsSectionDef,
  type SettingsTab,
} from "./registry";

/** Where a walk is: the pages the person ticked, the one it is on, and the section seen last on each. */
export interface Walk {
  pages: SettingsTab[];
  page: SettingsTab;
  seen: Partial<Record<SettingsTab, string>>;
}

const KEY = "pm.settings.walk";

/** A walk that was stopped on the way, on this computer. */
export function readWalk(): Walk | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Walk> | null;
    const known = (id: unknown): id is SettingsTab => SETTINGS_TABS.some((t) => t.id === id);
    const pages = Array.isArray(kept?.pages) ? kept.pages.filter(known) : [];
    if (!known(kept?.page) || !pages.includes(kept.page)) return null;
    return { pages, page: kept.page, seen: kept.seen ?? {} };
  } catch {
    return null;
  }
}

/** Keep it, or forget it at the end. */
export function writeWalk(walk: Walk | null): void {
  try {
    if (walk) localStorage.setItem(KEY, JSON.stringify(walk));
    else localStorage.removeItem(KEY);
  } catch {
    /* best-effort: it holds while Settings is open */
  }
}

/** Every page there is now, in the rail's order, by its heading. */
export const walkGroups = (features: SettingsFeatures) =>
  visibleGroups(SETTINGS_GROUPS, features).map((g) => ({ header: g.header, tabs: g.tabs }));

/** The pages of a walk that are there now: one can go as its feature is switched off on the way. */
export function pagesNow(walk: Walk, features: SettingsFeatures): SettingsTab[] {
  const shown = walkGroups(features).flatMap((g) => g.tabs.map((t) => t.id));
  return walk.pages.filter((p) => shown.includes(p));
}

/** The page before or after the one the walk is on, or null at either end. */
export function pageBeside(
  walk: Walk,
  features: SettingsFeatures,
  step: 1 | -1,
): SettingsTab | null {
  const now = pagesNow(walk, features);
  // By its place among all that were ticked, so a page that has gone still has a next one.
  for (let i = walk.pages.indexOf(walk.page) + step; i in walk.pages; i += step)
    if (now.includes(walk.pages[i])) return walk.pages[i];
  return null;
}

/** The page the walk is on, or the nearest one that is still there. */
export const pageToShow = (walk: Walk, features: SettingsFeatures): SettingsTab | null =>
  pagesNow(walk, features).includes(walk.page)
    ? walk.page
    : (pageBeside(walk, features, 1) ?? pageBeside(walk, features, -1));

/** The sections of a page the walk stops at, of those that are there. */
export const stopsOf = (here: readonly SettingsSectionDef[]): SettingsSectionDef[] =>
  here.filter((s) => s.walk !== false && s.id !== RESET_SECTION.id);
