// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's top-level navigation, in one place (Mods spec §1.17). The list used to be hand-written four
// times, each copy with its own gating: the `View` union and the NavItem block in Sidebar, the
// palette's NAV_DESTS (with the Teach/Map gate copied in), and App's "fall back to Focus" effect.
// Every one of them now reads the entries and the resolver here, so a tab added once (a mod's, in a
// later slice) appears in the sidebar, in Ctrl K and in the fallback together.
//
// PLACEMENT is the user's say over that list: right-click a tab to pin it to the top or hide it, or
// hold it for a second and drag it to a new place (`moveEntry`; the menu's Move up and Move down do
// the same a step at a time). It is chrome, not content (a closed set of tab ids), so it lives in
// this device's localStorage like the folds and the Focus panels, never in the encrypted store
// (storedPrefs says why). Settings keeps only its Reset: the controls live on the tabs ("one
// control, one home").
//
// THE RULE (spec §1.17, verbatim in `resolveNav`): an entry shows when it is pinned, or when it isn't
// hidden and `defaultShown(depth)` is true; pinned entries come first, in pinned order. The rest
// follow in the user's `order` where they gave one (a drag), else in canonical order. Two things
// sit outside it on purpose:
//   - `requires` is a capability, not a default. Dev exists only in developer mode and Meetings only
//     while its mod runs, and no pin can bring back a tab whose capability is off.
//   - A HIDDEN tab stays reachable from Ctrl K, but a tab its Depth leaves out by default does not.
//     That is today's Glance: no Teach, Review or Map anywhere until you ask for them, and asking
//     ("Show" in the right-click menu) pins them, the only thing the rule lets override a default.
//
// Review and Teach are one feature, the "learning tools", and have been since they shared a single
// Settings switch: `group` makes them pin, hide and show together, so hiding either keeps that
// switch's meaning, including the inline review controls (`useLearningToolsVisible`).

import { useMemo, useSyncExternalStore } from "react";
import { useTheme, type Depth } from "../theme";
import { useDevMode } from "./capabilities";
import type { MenuItem } from "./contextMenu";
import { useMeetingsOn } from "./dictation/on";
import { useModRows } from "./modRows";
import { cleanModChars, quoteName } from "./modTextClean";
import type { ModInfo } from "./modsTypes";
import { PERSON_UID, readTarget, type Target } from "./targets";
import { isTearingDown } from "./teardown";

/** PM's own views. "project" is a view with no sidebar entry: it's reached from Focus (and the
 *  palette), and Focus stays lit while it's open. */
export type CoreView =
  | "focus"
  | "project"
  | "chat"
  | "assistant"
  | "calendar"
  | "mail"
  | "people"
  | "documents"
  | "meetings"
  | "review"
  | "teach"
  | "mods"
  | "dev";

/** A mod's own tab, `mod:<mod id>`. An installed mod that names a tab contributes one
 *  (`modNavEntries`, from the rows `lib/modRows` reads); App draws it through ModTab, which puts
 *  the mod's frame in it when the mod can run (behind the Mods notice, until it is accepted on this
 *  computer) and PM's own panel when it can't. */
export type ModView = `mod:${string}`;

export type View = CoreView | ModView;

/** The views that have a sidebar entry. */
export type NavId = Exclude<CoreView, "project"> | ModView;

export interface NavEntryDef {
  id: NavId;
  label: string;
  /** Who contributed the entry. Mods' entries are appended after the core ones. */
  source: "core" | "mod";
  /** Help mode's registry id. Core ids stay literals (`help.ts` defines each one); a mod's is
   *  computed from its id. */
  helpId: string;
  /** Whether the user may hide it. Focus can't (it's home, and where every fallback lands), nor can
   *  Dev (developer mode is its switch), nor the Mods tab (spec §1.13: it is where a mod is paused,
   *  removed or shown again, so it must always be there). */
  hideable: boolean;
  /** Shown at this Depth when the user has said nothing. */
  defaultShown: (depth: Depth) => boolean;
  /** A capability the entry needs to exist at all. Off means nowhere: sidebar, Ctrl K and menus. */
  requires?: "devMode" | "meetings";
  /** A mod whose files aren't on this computer: nowhere to be seen, like a capability that is off,
   *  but still counted when an order is written, so its place is there when it comes back. */
  absent?: boolean;
  /** Entries in one group pin, hide and show as one. */
  group?: string;
  /** Other views that light this entry, as an open project lights Focus. */
  alsoActiveOn?: readonly View[];
}

/** The user's placement on this device. Ids PM doesn't know (a mod that isn't installed, a tab a
 *  later build dropped) are kept in storage and ignored by the resolver. */
export interface NavPlacement {
  readonly hidden: readonly string[];
  readonly pinned: readonly string[];
  /** The order of the tabs that aren't pinned (`pinned` is in its own order already), once the user
   *  has moved one. Tabs it doesn't list follow the ones it does, in canonical order: a core tab a
   *  later build adds, Dev when developer mode turns on, a mod installed since. A pinned tab may be
   *  listed too: that is where Unpin puts it back. Left out when there is none, so a placement
   *  nobody reordered reads and stores exactly as it did before there was an order. */
  readonly order?: readonly string[];
}

export interface NavContext {
  depth: Depth;
  devMode: boolean;
  /** The Meetings mod runs. */
  meetings?: boolean;
}

export interface ResolvedNav {
  /** In the sidebar, in order. */
  shown: NavEntryDef[];
  /** Hidden by the user: not in the sidebar, still in Ctrl K and the menu's tick list. */
  hidden: NavEntryDef[];
  /** Left out by default at this Depth: only the menu's tick (which pins) brings one back. */
  dormant: NavEntryDef[];
}

/** The learning tools' group: Review and Teach. */
export const LEARNING_GROUP = "learning";

const always = () => true;
// The optional reveals: hidden on Glance, shown on Day and Everything (what `teachVisible` and
// `mapVisible` computed for "auto").
const notMinimal = (depth: Depth) => depth !== "min";

/** PM's own entries, in canonical order (the order the sidebar has always had). */
export const CORE_NAV: readonly NavEntryDef[] = [
  {
    id: "focus",
    label: "Focus",
    source: "core",
    helpId: "nav-focus",
    hideable: false,
    defaultShown: always,
    alsoActiveOn: ["project"],
  },
  {
    id: "chat",
    label: "Chats",
    source: "core",
    helpId: "nav-chat",
    hideable: true,
    defaultShown: always,
  },
  // The assistant's own tab (#1440), at every Depth and whether it is on or off: its switch is in it.
  {
    id: "assistant",
    label: "Assistant",
    source: "core",
    helpId: "nav-assistant",
    hideable: true,
    defaultShown: always,
  },
  {
    id: "calendar",
    label: "Calendar",
    source: "core",
    helpId: "nav-calendar",
    hideable: true,
    defaultShown: always,
  },
  // Mail (#1450), at every Depth and whether an account is linked or not: the tab says how to link one.
  {
    id: "mail",
    label: "Mail",
    source: "core",
    helpId: "nav-mail",
    hideable: true,
    defaultShown: always,
  },
  // The address book (Contacts, PR A): a core tab at every Depth, pin- and hide-able like the rest.
  {
    id: "people",
    label: "People",
    source: "core",
    helpId: "nav-people",
    hideable: true,
    defaultShown: always,
  },
  {
    id: "documents",
    label: "Documents",
    source: "core",
    helpId: "nav-documents",
    hideable: true,
    defaultShown: always,
  },
  // PM's own tab, switched on by a mod (#1271): the recorder is PM's, and the mod only says that it is wanted.
  {
    id: "meetings",
    label: "Meetings",
    source: "core",
    helpId: "nav-meetings",
    hideable: true,
    defaultShown: always,
    requires: "meetings",
  },
  {
    id: "review",
    label: "Review",
    source: "core",
    helpId: "nav-review",
    hideable: true,
    defaultShown: notMinimal,
    group: LEARNING_GROUP,
  },
  {
    id: "teach",
    label: "Teach",
    source: "core",
    helpId: "nav-teach",
    hideable: true,
    defaultShown: notMinimal,
    group: LEARNING_GROUP,
  },
  // The Mods tab (spec §1.13): a core entry, never hideable, shown at every Depth. Mods' own tabs
  // are not listed here; `useNav` appends them (`source: "mod"`, `id: "mod:<id>"`).
  {
    id: "mods",
    label: "Mods",
    source: "core",
    helpId: "nav-mods",
    hideable: false,
    defaultShown: always,
  },
  {
    id: "dev",
    label: "Dev",
    source: "core",
    helpId: "nav-dev",
    hideable: false,
    defaultShown: always,
    requires: "devMode",
  },
];

// --- mods' own tabs (pure) -----------------------------------------------------------------------

/** The most characters a mod's tab name shows: a sidebar row, a menu line and a palette row are all
 *  one line, and the name is the mod's to choose, so PM holds it to a length and a kind of text. */
export const MOD_TAB_LABEL_MAX = 40;

/** One literal help id for every mod's tab: help mode can't see inside a frame, and an id computed
 *  from the mod's id would point at no entry (the registry is static). */
export const MOD_TAB_HELP_ID = "nav-mod-tab";

/** What a mod's tab is called in PM's own chrome. The mod chose the words, so they are treated as
 *  untrusted text: control and format characters go (a right-to-left override could reorder the
 *  whole row), whitespace collapses, and the length is capped. A name that comes out empty falls
 *  back to the mod's own name, cleaned the same way, then to "Mod". */
export function modTabLabel(navTab: string | null, name: string): string {
  for (const raw of [navTab, name]) {
    if (raw === null) continue;
    const clean = cleanModChars(raw).replace(/\s+/g, " ").trim();
    if (clean === "") continue;
    const chars = Array.from(clean);
    return chars.length > MOD_TAB_LABEL_MAX
      ? `${chars.slice(0, MOD_TAB_LABEL_MAX - 1).join("")}…`
      : clean;
  }
  return "Mod";
}

/** The tabs installed mods contribute, in a steady order (by label, then id), after PM's own. A mod
 *  that names no tab contributes none. Every installed mod with a tab has one, whatever its
 *  standing: a paused or waiting mod's tab says so and offers the way back (ModTab). The exception
 *  is a mod whose files are missing (a restored backup, say): its entry is `absent` until they are
 *  installed again. */
export function modNavEntries(
  rows: readonly (Pick<ModInfo, "id" | "name" | "navTab"> &
    Partial<Pick<ModInfo, "pending" | "state">>)[],
): NavEntryDef[] {
  const seen = new Set<string>();
  const out: NavEntryDef[] = [];
  for (const row of rows) {
    // An id the grammar wouldn't allow can't be pinned or hidden (the placement drops it), so it
    // gets no tab at all rather than one that behaves differently from every other.
    if (row.navTab === null || !MOD_ID.test(row.id) || seen.has(row.id)) continue;
    seen.add(row.id);
    out.push({
      id: `mod:${row.id}`,
      label: modTabLabel(row.navTab, row.name),
      source: "mod",
      helpId: MOD_TAB_HELP_ID,
      hideable: true,
      ...(row.state?.kind === "files-missing" ? { absent: true } : {}),
      // A placeholder (PM is still installing the mod) shows by the old tab's rule, so a Glance-level
      // user doesn't see the tab flicker in and then hide once the mod lands: the installed-hidden rule
      // (`placementAfterPilotLanded`) runs only after landing. A landed mod's tab is "always".
      defaultShown:
        row.pending === true ? (PILOT_CORE_TAB.get(row.id)?.shown ?? notMinimal) : always,
    });
  }
  return out.sort(
    (a, b) => a.label.localeCompare(b.label) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

// --- the resolver (pure) -------------------------------------------------------------------------

function available(entry: NavEntryDef, ctx: NavContext): boolean {
  return !entry.absent && (entry.requires === undefined || ctx[entry.requires] === true);
}

/** `entries` in the user's `order`: the ones it lists first, as it lists them, then the rest in the
 *  order they came. Ids it holds that name no entry are passed over. */
function inOrder(
  entries: readonly NavEntryDef[],
  order: readonly string[] | undefined,
): readonly NavEntryDef[] {
  if (!order || order.length === 0) return entries;
  const rank = new Map<string, number>();
  order.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i);
  });
  const at = (e: NavEntryDef, i: number) => rank.get(e.id) ?? order.length + i;
  return entries
    .map((e, i) => ({ e, r: at(e, i) }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.e);
}

/** Split `entries` into what the sidebar shows (in order), what the user hid, and what this Depth
 *  leaves out. Entries whose capability is off appear in none of them. */
export function resolveNav(
  entries: readonly NavEntryDef[],
  placement: NavPlacement,
  ctx: NavContext,
): ResolvedNav {
  // In the user's order throughout, so a hidden tab is offered in Ctrl K where the user put it too.
  const usable = inOrder(
    entries.filter((e) => available(e, ctx)),
    placement.order,
  );
  const byId = new Map(usable.map((e) => [e.id as string, e]));
  const pinned: NavEntryDef[] = [];
  for (const id of placement.pinned) {
    const entry = byId.get(id);
    if (entry && !pinned.includes(entry)) pinned.push(entry);
  }
  const hiddenIds = new Set(placement.hidden);
  const rest: NavEntryDef[] = [];
  const hidden: NavEntryDef[] = [];
  const dormant: NavEntryDef[] = [];
  for (const entry of usable) {
    if (pinned.includes(entry)) continue;
    // A stored "hidden" on an entry that can't hide (Focus, say, from a hand-edited value) is
    // ignored rather than obeyed: those entries' whole point is that they're always there.
    if (entry.hideable && hiddenIds.has(entry.id)) hidden.push(entry);
    else if (entry.defaultShown(ctx.depth)) rest.push(entry);
    else dormant.push(entry);
  }
  return { shown: [...pinned, ...rest], hidden, dormant };
}

/** Whether `entry` is the one to light for `view`. */
export function isActiveEntry(entry: NavEntryDef, view: View): boolean {
  return entry.id === view || (entry.alsoActiveOn?.includes(view) ?? false);
}

/** Whether App may stay on `view`. A view with no entry of its own ("project") always may; an
 *  entry's view may while it's shown or hidden, since a hidden tab is still a Ctrl K away. One that
 *  is gone (developer mode off, Glance's default, a mod that isn't there) sends App to Focus.
 *  `modsKnown` is whether the installed mods have been read: while they haven't (the store has just
 *  re-opened and the list is being read again) a mod's tab is unknown, not gone, so it stays. */
export function isReachable(
  view: View,
  entries: readonly NavEntryDef[],
  resolved: ResolvedNav,
  modsKnown: boolean,
): boolean {
  if (isModView(view) && !modsKnown) return true;
  if (!isModView(view) && !entries.some((e) => e.id === view)) return true;
  // A mod that is still installed but has no files has no tab, yet a link to it (a Calendar dot)
  // lands on its panel, which says what is missing and offers the way back.
  if (entries.some((e) => e.id === view && e.absent)) return true;
  return [...resolved.shown, ...resolved.hidden].some((e) => e.id === view);
}

export function isModView(view: View): view is ModView {
  return view.startsWith("mod:");
}

/** Whether `view` is drawn by the mods' code: the Mods tab or a mod's own tab. App sends exactly
 *  these to ModsRoute, so a `mod:` view can't fall through to a branch that draws something else. */
export function isModsRoute(view: string): boolean {
  return view === "mods" || view.startsWith("mod:");
}

/** Whether the learning tools show: what `teachVisible` meant. It also governs the review controls
 *  inline in Documents and a project's files, and Documents' jump to Review. */
export function learningToolsShown(resolved: ResolvedNav): boolean {
  return resolved.shown.some((e) => e.group === LEARNING_GROUP);
}

// --- placement changes (pure) --------------------------------------------------------------------

/** `id`'s entry and its group mates, in canonical order; empty for an unknown id. */
function unitOf(entries: readonly NavEntryDef[], id: string): NavEntryDef[] {
  const entry = entries.find((e) => e.id === id);
  if (!entry) return [];
  return entry.group ? entries.filter((e) => e.group === entry.group) : [entry];
}

const without = (list: readonly string[], ids: readonly string[]) =>
  list.filter((x) => !ids.includes(x));

/** Pin `id` (and its group) after anything already pinned. Pinning un-hides. */
export function pinEntry(
  placement: NavPlacement,
  id: string,
  entries: readonly NavEntryDef[],
): NavPlacement {
  const ids = unitOf(entries, id).map((e) => e.id as string);
  if (ids.length === 0) return placement;
  return {
    ...placement,
    hidden: without(placement.hidden, ids),
    pinned: [...placement.pinned, ...ids.filter((x) => !placement.pinned.includes(x))],
  };
}

export function unpinEntry(
  placement: NavPlacement,
  id: string,
  entries: readonly NavEntryDef[],
): NavPlacement {
  const ids = unitOf(entries, id).map((e) => e.id as string);
  if (ids.length === 0) return placement;
  return { ...placement, pinned: without(placement.pinned, ids) };
}

/** Hide `id` (and its group). Hiding unpins too, or the pin would keep it showing. An entry that
 *  can't hide is left as it is. */
export function hideEntry(
  placement: NavPlacement,
  id: string,
  entries: readonly NavEntryDef[],
): NavPlacement {
  const unit = unitOf(entries, id).filter((e) => e.hideable);
  if (unit.length === 0) return placement;
  const ids = unit.map((e) => e.id as string);
  return {
    ...placement,
    hidden: [...placement.hidden, ...ids.filter((x) => !placement.hidden.includes(x))],
    pinned: without(placement.pinned, ids),
  };
}

/** Bring `id` (and its group) back into the sidebar: un-hide it, and pin whatever this Depth would
 *  still leave out, because a pin is the only thing that overrides a default. */
export function showEntry(
  placement: NavPlacement,
  id: string,
  entries: readonly NavEntryDef[],
  ctx: NavContext,
): NavPlacement {
  const unit = unitOf(entries, id);
  if (unit.length === 0) return placement;
  const ids = unit.map((e) => e.id as string);
  const pinned = [...placement.pinned];
  for (const e of unit) {
    if (!e.defaultShown(ctx.depth) && !pinned.includes(e.id)) pinned.push(e.id);
  }
  return { ...placement, hidden: without(placement.hidden, ids), pinned };
}

// --- moving a tab (pure) -------------------------------------------------------------------------

/** Where a moved tab lands: in the pinned group (`pinned`) or below it, before the `index`-th tab of
 *  that group that stays. Counted with the moved tab and its group mates taken out, so a slot never
 *  counts the tab itself, and there is no slot between Review and Teach: they move as one, and no
 *  other tab lands between them either (`clampSlot`). */
export interface NavSlot {
  readonly pinned: boolean;
  readonly index: number;
}

/** What moving one shown tab works with. */
export interface NavMoveFrame {
  /** The tab and its group mates, in canonical order: they move as one, as they pin and hide. */
  readonly unit: readonly NavEntryDef[];
  /** "Review and Teach"; "Calendar". */
  readonly name: string;
  /** The shown tabs that stay, in the pinned group and below it, in order. */
  readonly pinned: readonly NavEntryDef[];
  readonly rest: readonly NavEntryDef[];
  /** Whether there is a pinned group to drop into: something is pinned, the tab itself included.
   *  With nothing pinned a move only reorders; "Pin to the top" is what starts the group. */
  readonly pinGroup: boolean;
  /** Whether the tab may leave the pinned group. Not when this Depth would then leave it out (the
   *  learning tools on Glance show BECAUSE they are pinned): a drop must never make a tab vanish. */
  readonly canUnpin: boolean;
  /** Where the tab is now. */
  readonly from: NavSlot;
}

/** The frame for moving `id`, or null when it isn't in the sidebar (only a tab you can see moves). */
export function navMoveFrame(
  entries: readonly NavEntryDef[],
  placement: NavPlacement,
  ctx: NavContext,
  id: string,
): NavMoveFrame | null {
  const { shown } = resolveNav(entries, placement, ctx);
  const at = shown.findIndex((e) => e.id === id);
  if (at < 0) return null;
  const unit = unitOf(entries, id).filter((e) => available(e, ctx));
  const isPinned = (e: NavEntryDef) => placement.pinned.includes(e.id);
  const stays = (e: NavEntryDef) => !unit.includes(e);
  const pinned = shown.filter((e) => stays(e) && isPinned(e));
  const rest = shown.filter((e) => stays(e) && !isPinned(e));
  const fromPinned = isPinned(shown[at]);
  const before = shown.slice(0, at).filter((e) => stays(e) && isPinned(e) === fromPinned);
  return {
    unit,
    name: names(unit),
    pinned,
    rest,
    pinGroup: fromPinned || pinned.length > 0,
    canUnpin: unit.every((e) => e.defaultShown(ctx.depth)),
    from: { pinned: fromPinned, index: before.length },
  };
}

/** `slot` made one the frame can take: no pinned group means no pinning by a drop, a tab that can't
 *  leave the pinned group is put back where it was when dropped below the line (a drop that misses
 *  the group is no move, not a move to its end), the index is held to the group's length, and a
 *  slot between two group mates (Review and Teach) goes past the pair. */
function clampSlot(frame: NavMoveFrame, slot: NavSlot): NavSlot {
  if (!frame.pinGroup) {
    return outsideUnits(frame, {
      pinned: false,
      index: clampIndex(slot.index, frame.rest.length),
    });
  }
  if (!slot.pinned && !frame.canUnpin) return frame.from;
  const max = (slot.pinned ? frame.pinned : frame.rest).length;
  return outsideUnits(frame, { pinned: slot.pinned, index: clampIndex(slot.index, max) });
}

/** `slot` moved off the inside of a group whose mates sit side by side: they pin, hide and move as
 *  one, so a tab put between them would split what is one block everywhere else (a drop could: a
 *  live test left the Pinboard's tab between them). It goes past the pair, away from where the tab
 *  came from, so the menu's Move down from above the pair lands below it and Move up from below
 *  lands above. (A drag aims at the nearer end already: its marks for the pair sit at the pair's
 *  middle.) */
function outsideUnits(frame: NavMoveFrame, slot: NavSlot): NavSlot {
  // Where the tab already is stays where it is, even between the pair (a placement from before this
  // rule): a put-back is no move, and `clampSlot` gives the same slot however often it runs.
  if (slot.pinned === frame.from.pinned && slot.index === frame.from.index) return slot;
  const list = slot.pinned ? frame.pinned : frame.rest;
  const group = list[slot.index]?.group;
  if (group === undefined || list[slot.index - 1]?.group !== group) return slot;
  const { from } = frame;
  const down = slot.pinned === from.pinned ? slot.index > from.index : from.pinned;
  let index = slot.index;
  if (down) while (list[index]?.group === group) index++;
  else while (list[index - 1]?.group === group) index--;
  return { pinned: slot.pinned, index };
}

function clampIndex(index: number, max: number): number {
  return Number.isFinite(index) ? Math.max(0, Math.min(max, Math.trunc(index))) : max;
}

/** The slot a drop names, from how many of the drag's marks lie above the pointer (`dropSlot`).
 *  The marks are the middles of the pinned tabs that stay, then (when there is a pinned group) the
 *  line between the groups, then the middles of the rest. So the two drops either side of that line
 *  differ: just above it is the end of the pinned group, just below it the top of the rest. */
export function navSlotAt(frame: NavMoveFrame, above: number): NavSlot {
  const p = frame.pinned.length;
  const slot: NavSlot = !frame.pinGroup
    ? { pinned: false, index: above }
    : above <= p
      ? { pinned: true, index: above }
      : { pinned: false, index: above - p - 1 };
  return clampSlot(frame, slot);
}

/** How many of `marks` (heights down the page, top to bottom) lie above `y`. */
export function dropSlot(marks: readonly number[], y: number): number {
  let above = 0;
  for (const m of marks) if (y > m) above += 1;
  return above;
}

/** `list` with `ids` taken out and put back together before the `index`-th of `visible`, or after
 *  the last of them for an index past the end. Ids in `list` that aren't visible (a hidden tab, Dev
 *  with developer mode off, a mod not installed now) keep their places among the rest, so each
 *  comes back where it was. With nothing visible to place against, the ids go back where the first
 *  of them was, or at the end. */
function placeIn(
  list: readonly string[],
  ids: readonly string[],
  visible: readonly NavEntryDef[],
  index: number,
): string[] {
  const was = list.findIndex((x) => ids.includes(x));
  const out = without(list, ids);
  const next = visible[index];
  const prev = visible[index - 1];
  let at = next ? out.indexOf(next.id) : prev ? out.indexOf(prev.id) + 1 : was;
  if (at < 0) at = out.length;
  out.splice(at, 0, ...ids);
  return out;
}

/** Move `id` (and its group) to `slot`. Into the pinned group pins it there; out of it unpins it, so
 *  a drag and the menu's Pin are one idea, not two orderings. A tab put in the sidebar is un-hidden
 *  (only a hand-edited value can have a shown tab hidden too). A move to where the tab already is
 *  returns `placement` itself, so the caller can tell nothing changed, unless the move joins a group
 *  that another tab had parted. */
export function moveEntry(
  placement: NavPlacement,
  entries: readonly NavEntryDef[],
  ctx: NavContext,
  id: string,
  slot: NavSlot,
): NavPlacement {
  const frame = navMoveFrame(entries, placement, ctx, id);
  if (!frame) return placement;
  const to = clampSlot(frame, slot);
  // Where the tab already is: no move, unless its group mates are apart (another tab dropped between
  // Review and Teach before that was refused). Then the same place still joins them, so the drop the
  // line showed isn't put back.
  const unchanged = to.pinned === frame.from.pinned && to.index === frame.from.index;
  if (unchanged && unitTogether(resolveNav(entries, placement, ctx).shown, frame.unit)) {
    return placement;
  }
  const ids = frame.unit.map((e) => e.id as string);
  const hidden = without(placement.hidden, ids);
  if (to.pinned) {
    return { ...placement, hidden, pinned: placeIn(placement.pinned, ids, frame.pinned, to.index) };
  }
  // Spliced into the order already stored, never rebuilt from what shows now: a tab that is
  // hidden or can't show at the moment (Dev, a mod not installed here) keeps its own slot.
  const order = placeIn(fullOrder(placement.order, entries), ids, frame.rest, to.index);
  const next: NavPlacement = { hidden, pinned: without(placement.pinned, ids) };
  return orderChangesAnything(order, entries) ? { ...next, order } : next;
}

/** Whether the tabs of `unit` that show sit side by side in the sidebar (a hidden tab between them
 *  doesn't part them: it isn't drawn). */
function unitTogether(shown: readonly NavEntryDef[], unit: readonly NavEntryDef[]): boolean {
  const at = unit
    .map((u) => shown.findIndex((e) => e.id === u.id))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b);
  return at.every((i, k) => k === 0 || i === at[k - 1] + 1);
}

/** The stored order with every entry it doesn't list after it, in canonical order: what the
 *  resolver does with an unlisted tab, written out so a move can be placed against any of them. */
function fullOrder(
  order: readonly string[] | undefined,
  entries: readonly NavEntryDef[],
): string[] {
  const out = [...(order ?? [])];
  for (const e of entries) if (!out.includes(e.id)) out.push(e.id);
  return out;
}

/** Whether `order` puts PM's known entries anywhere but canonical order. One that doesn't is left
 *  out, so dragging every tab back where it started leaves nothing for Reset to undo. (Ids PM
 *  doesn't know now, such as a mod uninstalled on this device, go with it: only their remembered
 *  slot is lost, never the order of a tab that shows.) */
function orderChangesAnything(order: readonly string[], entries: readonly NavEntryDef[]): boolean {
  const known = new Set<string>(entries.map((e) => e.id));
  const listed = order.filter((id) => known.has(id));
  return listed.some((id, i) => id !== entries[i]?.id);
}

/** "Review and Teach"; "Map". */
function names(unit: readonly NavEntryDef[]): string {
  // A mod chose its tab's name, so in a menu item it is quoted and marked (the sidebar and Ctrl K
  // mark it too): "Hide “Review” (mod)" can't be taken for PM's own Review tab.
  const labels = unit.map((e) => (e.source === "mod" ? `${quoteName(e.label)} (mod)` : e.label));
  return labels.length <= 1
    ? (labels[0] ?? "")
    : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** Why a tab can't be moved yet, or null when it can: the installed mods have to be read first, so
 *  an order is never written that keeps no slot for a tab that merely hasn't loaded. Said in the
 *  menu under the greyed Moves and in the live region after a hold that picked nothing up. */
export function navMovesBlocked(modsKnown: boolean, readFailed: boolean): string | null {
  if (modsKnown) return null;
  return readFailed
    ? "Tabs can't be moved: PM couldn't read the installed mods."
    : "Tabs can be moved once the installed mods are read.";
}

/** The right-click menu over the sidebar's tabs: Pin / Unpin, Move up, Move down and Hide for the
 *  tab under the pointer (`targetId`, null on the empty part of the list), then every tab with a tick
 *  box: ticked is in the sidebar. The menu stays open while ticking, so a tab hidden from it keeps its
 *  own rows, greyed, and nothing moves under the pointer. `apply` receives the new placement, and with a Move the id of the tab that
 *  moved (so the caller can give it back the keyboard focus a reorder takes away); the caller
 *  persists it. `movesBlocked` (the reason, in words) greys the Moves and is shown under them, so a
 *  greyed item says why: until the installed mods are read, an order written would keep no slot
 *  for their tabs. */
export function navMenuItems(
  targetId: string | null,
  entries: readonly NavEntryDef[],
  placement: NavPlacement,
  ctx: NavContext,
  apply: (next: NavPlacement, moved?: string) => void,
  movesBlocked: string | null = null,
): MenuItem[] {
  const canMove = movesBlocked === null;
  const resolved = resolveNav(entries, placement, ctx);
  const items: MenuItem[] = [];
  const usable = entries.filter((e) => available(e, ctx));
  const isShown = (e: NavEntryDef) => resolved.shown.includes(e);
  const target = usable.find((e) => e.id === targetId);
  if (target) {
    const gone = !isShown(target);
    // Only the mates that exist here: a group never names a tab the user can't have.
    const unit = unitOf(entries, target.id).filter((e) => available(e, ctx));
    const both = unit.length > 1 ? ` ${names(unit)}` : "";
    if (placement.pinned.includes(target.id)) {
      items.push({
        label: `Unpin${both}`,
        disabled: gone,
        onSelect: () => apply(unpinEntry(placement, target.id, entries)),
      });
    } else {
      items.push({
        label: `Pin${both} to the top`,
        disabled: gone,
        onSelect: () => apply(pinEntry(placement, target.id, entries)),
      });
    }
    // The way to reorder without holding and dragging: a step within the tab's own group, so they
    // never pin or unpin (Pin and Unpin above do that). Greyed at either end of the group.
    const frame = navMoveFrame(entries, placement, ctx, target.id);
    if (!frame) {
      const row = (way: string) => ({
        label: `Move${both} ${way}`,
        disabled: true,
        onSelect: () => {},
      });
      items.push(row("up"), row("down"));
    } else {
      const { pinned, index } = frame.from;
      const size = (pinned ? frame.pinned : frame.rest).length;
      const step = (by: number) => () =>
        apply(
          moveEntry(placement, entries, ctx, target.id, { pinned, index: index + by }),
          target.id,
        );
      items.push(
        { label: `Move${both} up`, disabled: !canMove || index === 0, onSelect: step(-1) },
        { label: `Move${both} down`, disabled: !canMove || index >= size, onSelect: step(1) },
      );
    }
    // A greyed Move with no word on why reads as broken: say what it waits for.
    if (movesBlocked !== null)
      items.push({ label: movesBlocked, disabled: true, onSelect: () => {} });
    if (target.hideable) {
      items.push({
        label: `Hide${both}`,
        disabled: gone,
        onSelect: () => apply(hideEntry(placement, target.id, entries)),
      });
    }
  }
  // One row per unit, so the learning tools go and come back together. In the user's order without the
  // pins, which a tick can change: a row must not move while its neighbours are ticked.
  const listed = new Set<string>();
  items.push({ kind: "separator" });
  for (const entry of inOrder(usable, placement.order)) {
    const key = entry.group ?? entry.id;
    if (listed.has(key)) continue;
    listed.add(key);
    const unit = unitOf(entries, entry.id).filter((e) => available(e, ctx));
    const on = unit.every(isShown);
    items.push({
      label: names(unit),
      toggle: true,
      checked: on,
      disabled: on && !entry.hideable,
      onSelect: () =>
        apply(
          on
            ? hideEntry(placement, entry.id, entries)
            : showEntry(placement, entry.id, entries, ctx),
        ),
    });
  }
  return items;
}

// --- storage (this device) -----------------------------------------------------------------------

export const NAV_PLACEMENT_KEY = "pm.nav.placement";
// The two Settings switches this replaces ("Review & Teach tabs", "Map tab"), each "auto" | "show"
// | "hide", which ThemeContext no longer reads. Adopted once into the placement, then removed.
export const LEGACY_TEACH_KEY = "pm:theme:teach";
export const LEGACY_MAP_KEY = "pm:theme:map";

const CHANGED_EVENT = "pm:settings-changed";
const EMPTY: NavPlacement = Object.freeze({ hidden: Object.freeze([]), pinned: Object.freeze([]) });
// More than any real sidebar holds: a corrupt or hostile value can't grow the work per render.
const MAX_IDS = 64;
// The mod id grammar (spec §1.2). Rust is the authority over ids; this only decides which stored
// strings are worth keeping for a mod that may be installed later.
export const MOD_ID = /^[a-z][a-z0-9-]{0,30}(\.[a-z][a-z0-9-]{0,30}){1,4}$/;
const CORE_IDS: ReadonlySet<string> = new Set(CORE_NAV.map((e) => e.id));

/** Whether a stored string could name a tab: one of PM's, or a well-formed `mod:<id>`. */
export function isNavIdShape(id: string, core: ReadonlySet<string> = CORE_IDS): boolean {
  return core.has(id) || (id.startsWith("mod:") && MOD_ID.test(id.slice(4)));
}

/** Core tabs that became a mod's tab, by the id a placement stored for them (the Map: `graph`
 *  became `mod:atlas.map`; the Pinboard's `pinboard` became `mod:atlas.pinboard`). Each takes effect
 *  only while PM's own list has no entry of the old id, which is so for both now. A pin or a hide
 *  the user made on the old tab belongs to the new one. */
const RENAMED_NAV_IDS: ReadonlyMap<string, string> = new Map([
  ["graph", "mod:atlas.map"],
  ["pinboard", "mod:atlas.pinboard"],
]);

/** The id a stored placement entry means now. The translation takes effect only while the old id is
 *  not one of PM's own entries (`core`), which is the case for `graph` now that the core Map tab is
 *  gone, so the pins and hides stored for it are carried over and not silently dropped as an id
 *  nobody knows. */
export function renamedNavId(id: string, core: ReadonlySet<string> = CORE_IDS): string {
  const to = RENAMED_NAV_IDS.get(id);
  return to !== undefined && !core.has(id) ? to : id;
}

/** The Pinboard's tab since it became a mod (`atlas.pinboard`, the Rust pilot table's id). The
 *  Calendar's dots and Runway cards open it from the main window and from the pop-out. */
export const PINBOARD_VIEW: ModView = "mod:atlas.pinboard";

/** Where a "show this in the main window" request lands. */
export type NavigateTarget =
  | { kind: "project"; project: string }
  | { kind: "view"; view: View }
  | { kind: "person"; uid: string }
  | { kind: "ask"; question: string }
  | { kind: "open"; target: Target };

/** What the main window does with a request from the pop-out Calendar or the briefing window
 *  (`main://navigate`), or null to ignore it. Each is a second webview, and the Rust relay passes its `view` through as a
 *  plain string, so the main window decides what it accepts: the Calendar, a project that was
 *  named, or a mod's tab by a well-formed id (a mod that isn't there lands on Focus, `isReachable`).
 *  The old `pinboard` view means the Pinboard's tab now. `people` is the People tab, at a person
 *  when it comes with a `person` of the people-uid shape; a malformed one is refused rather than
 *  trimmed to the bare tab. `chat` is only ever a question to ask in a new one, and
 *  `open` the address of one thing of PM's. Anything else is refused, never guessed at. */
export function navigateTarget(
  view: string,
  project?: string,
  person?: string,
  question?: string,
  target?: string,
): NavigateTarget | null {
  if (view === "project") {
    return project ? { kind: "project", project } : null;
  }
  if (view === "people") {
    if (person === undefined) return { kind: "view", view };
    return PERSON_UID.test(person) ? { kind: "person", uid: person } : null;
  }
  if (view === "chat") {
    const asked = question?.trim();
    return asked ? { kind: "ask", question: asked } : null;
  }
  if (view === "open") {
    const read = readTarget(target);
    return read ? { kind: "open", target: read } : null;
  }
  if (view === "calendar") return { kind: "view", view };
  if (view === "pinboard") return { kind: "view", view: PINBOARD_VIEW };
  if (view.startsWith("mod:") && isNavIdShape(view)) return { kind: "view", view: view as ModView };
  return null;
}

/** `placement` carrying `order` only when it has one: an empty order is no order, and leaving it
 *  out keeps a placement nobody reordered exactly the shape it always was. */
function withOrder(placement: NavPlacement, order: readonly string[] | undefined): NavPlacement {
  const { hidden, pinned } = placement;
  return order && order.length > 0 ? { hidden, pinned, order } : { hidden, pinned };
}

function cleanIds(value: unknown, core: ReadonlySet<string>): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const stored of value) {
    if (out.length >= MAX_IDS) break;
    if (typeof stored !== "string") continue;
    const id = renamedNavId(stored, core);
    if (isNavIdShape(id, core) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** A stored value, read defensively: anything malformed degrades to "nothing chosen". `core` is the
 *  set of PM's own tab ids (a test may pass a set that still has `graph`, to read the state before the core Map tab went). */
export function parsePlacement(
  raw: string | null,
  core: ReadonlySet<string> = CORE_IDS,
): NavPlacement {
  if (raw === null) return EMPTY;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return EMPTY;
    const v = value as Record<string, unknown>;
    return withOrder(
      { hidden: cleanIds(v.hidden, core), pinned: cleanIds(v.pinned, core) },
      cleanIds(v.order, core),
    );
  } catch {
    return EMPTY;
  }
}

/** The mods that took over a core tab: which tab, and whether it showed at a Depth when the user had
 *  said nothing. What "installed hidden" (below) preserves. */
const PILOT_CORE_TAB: ReadonlyMap<
  string,
  { tab: string; shown: (depth: Depth) => boolean; feature: string }
> = new Map([
  ["atlas.map", { tab: "graph", shown: notMinimal, feature: "Map" }],
  // The core Pinboard tab is gone, so the installed-hidden rule applies (`pilotHiddenRuleApplies`);
  // the tab was always shown, so the rule hides nothing, and its placeholder shows from the start.
  ["atlas.pinboard", { tab: "pinboard", shown: always, feature: "Pinboard" }],
]);

/** What the person used that made PM install `modId` for them ("Map"), or null when it isn't one of
 *  the mods PM installs on its own. Worded on the mod's first-open screen. */
export function pilotFeature(modId: string): string | null {
  return PILOT_CORE_TAB.get(modId)?.feature ?? null;
}

/** Every mod PM installs on its own for a feature it moved out of core, by id. */
export function pilotModIds(): string[] {
  return [...PILOT_CORE_TAB.keys()];
}

/** The id of the core tab a pilot mod took over (`graph` for the Map), or null for a mod that is no
 *  pilot. Pinned against the backend's table of pilots by a test. */
export function pilotCoreTab(modId: string): string | null {
  return PILOT_CORE_TAB.get(modId)?.tab ?? null;
}

/** Whether the installed-hidden rule applies to `modId` at all: only once the core tab it replaced
 *  is gone from PM's own entries (`core`), which it is for the Map and the Pinboard. A set that
 *  still names the tab says the core tab is still the user's own and the mod's arrival changes
 *  nothing they see. */
export function pilotHiddenRuleApplies(
  modId: string,
  core: ReadonlySet<string> = CORE_IDS,
): boolean {
  const pilot = PILOT_CORE_TAB.get(modId);
  return pilot !== undefined && !core.has(pilot.tab);
}

/** The placement after a pilot mod landed in this vault, on a device where its core tab wasn't
 *  showing (Glance, and not pinned): the new tab is added to the hidden set, so installing the mod
 *  doesn't make a tab appear that the user's sidebar had left out. A tab the user had pinned stays
 *  pinned, one already hidden is left as it is, and nothing changes while the core tab still exists
 *  ([`pilotHiddenRuleApplies`]). Pure. */
export function placementAfterPilotLanded(
  placement: NavPlacement,
  modId: string,
  depth: Depth,
  core: ReadonlySet<string> = CORE_IDS,
): NavPlacement {
  const id = `mod:${modId}`;
  if (!pilotHiddenRuleApplies(modId, core) || placement.pinned.includes(id)) return placement;
  if (PILOT_CORE_TAB.get(modId)?.shown(depth) || placement.hidden.includes(id)) return placement;
  return { ...placement, hidden: [...placement.hidden, id] };
}

/** The old Settings switches as a placement. "hide" hides. "show" meant shown whatever the Depth, so
 *  it pins only where `depth` would otherwise leave the tab out; elsewhere it is the default already
 *  and pinning would move the tab for nothing. */
export function adoptLegacy(teach: string | null, map: string | null, depth: Depth): NavPlacement {
  const hidden: string[] = [];
  const pinned: string[] = [];
  const adopt = (pref: string | null, ids: NavId[], shown: (id: NavId) => boolean) => {
    if (pref === "hide") hidden.push(...ids);
    if (pref === "show") {
      for (const id of ids) {
        if (!shown(id)) pinned.push(id);
      }
    }
  };
  adopt(
    teach,
    ["review", "teach"],
    (id) => CORE_NAV.find((e) => e.id === id)?.defaultShown(depth) ?? false,
  );
  // The Map is a mod now: its old switch lands on the mod's tab, by the old tab's Depth rule (kept in
  // PILOT_CORE_TAB), not by a `graph` entry that is no longer in CORE_NAV.
  const mapMod = PILOT_CORE_TAB.get("atlas.map");
  adopt(map, ["mod:atlas.map"], () => mapMod?.shown(depth) ?? false);
  return { hidden, pinned };
}

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key: string, value: string): boolean {
  if (isTearingDown()) return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
function lsRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* best-effort */
  }
}
function announce(): void {
  try {
    window.dispatchEvent(new Event(CHANGED_EVENT));
  } catch {
    /* non-browser context (tests) */
  }
}

/** The stored value, adopting the old switches the first time there's none. The adoption writes, so
 *  it runs once; if the write fails it is simply worked out again on the next read. */
function storedRaw(depth: Depth): string | null {
  const raw = lsGet(NAV_PLACEMENT_KEY);
  if (raw !== null) return raw;
  const teach = lsGet(LEGACY_TEACH_KEY);
  const map = lsGet(LEGACY_MAP_KEY);
  if (teach === null && map === null) return null;
  const adopted = JSON.stringify(adoptLegacy(teach, map, depth));
  if (lsSet(NAV_PLACEMENT_KEY, adopted)) {
    lsRemove(LEGACY_TEACH_KEY);
    lsRemove(LEGACY_MAP_KEY);
  }
  return adopted;
}

// Keyed on the raw string, so an unchanged value returns the same object: `useSyncExternalStore`
// re-renders forever on a snapshot that is new on every read.
let cache: { raw: string | null; value: NavPlacement } = { raw: null, value: EMPTY };

/** This device's placement. `depth` is used only to adopt the old switches. */
export function readNavPlacement(depth: Depth): NavPlacement {
  const raw = storedRaw(depth);
  if (raw !== cache.raw) cache = { raw, value: parsePlacement(raw) };
  return cache.value;
}

export function writeNavPlacement(placement: NavPlacement): void {
  if (lsSet(NAV_PLACEMENT_KEY, JSON.stringify(withOrder(placement, placement.order)))) announce();
}

/** Back to the shipped sidebar (Settings' one control for this). The old switches go too, or the
 *  next read would adopt them again. */
export function resetNavPlacement(): void {
  lsRemove(NAV_PLACEMENT_KEY);
  lsRemove(LEGACY_TEACH_KEY);
  lsRemove(LEGACY_MAP_KEY);
  announce();
}

/** Whether there is nothing for Reset to undo: nothing pinned, hidden or reordered. */
export function navPlacementIsDefault(placement: NavPlacement): boolean {
  return (
    placement.hidden.length === 0 &&
    placement.pinned.length === 0 &&
    (placement.order?.length ?? 0) === 0
  );
}

// Settings opens over a still-mounted sidebar, so both follow every write as it lands.
function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGED_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGED_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

// --- hooks ---------------------------------------------------------------------------------------

/** This device's placement, live. */
export function useNavPlacement(): NavPlacement {
  const { depth } = useTheme();
  return useSyncExternalStore(subscribe, () => readNavPlacement(depth));
}

/** The navigation as this user has it: PM's own entries, then the tabs installed mods contribute
 *  (from `lib/modRows`'s provider; with none above it, PM's own alone). The sidebar, Ctrl K and App's
 *  fallback all call this, so a mod's tab appears in all three together. `entries` replaces the
 *  list outright (the tests). */
export function useNav(entries?: readonly NavEntryDef[]) {
  const { depth } = useTheme();
  const { devMode } = useDevMode();
  const placement = useNavPlacement();
  const { rows } = useModRows();
  const all = useMemo(() => entries ?? [...CORE_NAV, ...modNavEntries(rows)], [entries, rows]);
  const meetings = useMeetingsOn();
  const ctx = useMemo<NavContext>(() => ({ depth, devMode, meetings }), [depth, devMode, meetings]);
  const resolved = useMemo(() => resolveNav(all, placement, ctx), [all, placement, ctx]);
  return { entries: all, placement, ctx, resolved };
}

/** Where one mod's tab stands on this device, and the two things the Mods tab's row can do about it:
 *  `show` is the "Show tab" a hidden mod tab's row offers, `hide` its opposite (both are the
 *  right-click menu's own changes, so the two can't disagree). A mod that names no tab has none to
 *  show or hide, and both do nothing. */
export function useModTab(modId: string): {
  state: "shown" | "hidden" | "none";
  show: () => void;
  hide: () => void;
} {
  const { entries, placement, ctx, resolved } = useNav();
  const id = `mod:${modId}`;
  const state = resolved.shown.some((e) => e.id === id)
    ? "shown"
    : resolved.hidden.some((e) => e.id === id)
      ? "hidden"
      : "none";
  return {
    state,
    show: () => {
      if (state !== "none") writeNavPlacement(showEntry(placement, id, entries, ctx));
    },
    hide: () => {
      if (state !== "none") writeNavPlacement(hideEntry(placement, id, entries));
    },
  };
}

/** After an uninstall: forget `tab` (a `mod:<id>`) in this device's placement, so a mod installed
 *  again later starts as the shipped sidebar would have it, not as it was left. */
export function forgetNavTab(tab: string): void {
  const raw = lsGet(NAV_PLACEMENT_KEY);
  if (raw === null) return;
  const placement = parsePlacement(raw);
  const order = placement.order ?? [];
  if (![placement.hidden, placement.pinned, order].some((list) => list.includes(tab))) return;
  writeNavPlacement(
    withOrder(
      {
        hidden: placement.hidden.filter((x) => x !== tab),
        pinned: placement.pinned.filter((x) => x !== tab),
      },
      order.filter((x) => x !== tab),
    ),
  );
}

/** `learningToolsShown` for a component that needs nothing else, and no developer mode: neither
 *  learning tool has a capability gate. */
export function useLearningToolsVisible(): boolean {
  const { depth } = useTheme();
  const placement = useNavPlacement();
  return useMemo(
    () => learningToolsShown(resolveNav(CORE_NAV, placement, { depth, devMode: false })),
    [placement, depth],
  );
}
