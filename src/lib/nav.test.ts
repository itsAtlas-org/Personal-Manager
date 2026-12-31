// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// lib/nav: the one sidebar list (Mods spec §1.17). What these pin is the rule — pinned first in
// pinned order, then what isn't hidden and shows by default at this Depth — and the promises that
// rest on it: an untouched install looks exactly as it did before the list was data, a hidden tab
// stays reachable, the learning tools move as one, and nothing a stored value says can show a tab
// whose capability is off or hide one that must always be there.

import { beforeEach, describe, expect, it } from "vitest";
import { ACUTE, MARK_ABOVE } from "../components/mods/modFixtures";
import type { MenuItem } from "./contextMenu";
import { HELP } from "./help";
import type { ModStanding } from "./modsTypes";
import {
  adoptLegacy,
  CORE_NAV,
  dropSlot,
  forgetNavTab,
  hideEntry,
  isActiveEntry,
  isNavIdShape,
  isReachable,
  learningToolsShown,
  LEGACY_MAP_KEY,
  LEGACY_TEACH_KEY,
  modNavEntries,
  modTabLabel,
  MOD_TAB_HELP_ID,
  MOD_TAB_LABEL_MAX,
  moveEntry,
  NAV_PLACEMENT_KEY,
  navigateTarget,
  navMenuItems,
  navMoveFrame,
  navMovesBlocked,
  navPlacementIsDefault,
  navSlotAt,
  PINBOARD_VIEW,
  parsePlacement,
  pinEntry,
  placementAfterPilotLanded,
  readNavPlacement,
  resetNavPlacement,
  resolveNav,
  showEntry,
  unpinEntry,
  writeNavPlacement,
  type NavContext,
  type NavEntryDef,
  type NavId,
  type NavPlacement,
  type NavSlot,
} from "./nav";

// The Map was a core tab: hideable, in no group, shown at every Depth but Glance. A good many rules
// below are about exactly that shape, and no core tab has it now (the Document Map is a mod's tab),
// so the list under test carries a stand-in with the same shape rather than the rules losing their
// subject. It is only ever in these lists; `CORE_NAV` itself is checked on its own where it matters.
const SPARE = "spare" as unknown as NavId;
const SPARE_TAB: NavEntryDef = {
  id: SPARE,
  label: "Spare",
  source: "core",
  helpId: "nav-teach",
  hideable: true,
  defaultShown: (depth) => depth !== "min",
};
// Mail's and Meetings' tabs are left out of it: they bring no rule of their own, and the
// slots below are counted against the tabs as they were before them.
const WITH_SPARE: readonly NavEntryDef[] = CORE_NAV.filter(
  (e) => e.id !== "mail" && e.id !== "meetings",
).flatMap((e) => (e.id === "mods" ? [SPARE_TAB, e] : [e]));

const NONE: NavPlacement = { hidden: [], pinned: [] };
const STANDARD: NavContext = { depth: "standard", devMode: false };
const MINIMAL: NavContext = { depth: "min", devMode: false };
const ids = (list: readonly NavEntryDef[]) => list.map((e) => e.id);
const shown = (p: NavPlacement, ctx: NavContext = STANDARD) =>
  ids(resolveNav(WITH_SPARE, p, ctx).shown);

// The hand-written sidebar this replaced, in its order, with its gates, then the Mods tab (spec
// §1.13), which sits after Teach and before Dev.
const BEFORE = [
  "focus",
  "chat",
  "calendar",
  "people",
  "documents",
  "review",
  "teach",
  SPARE,
  "mods",
];

describe("resolveNav: the default", () => {
  it("is the sidebar as it was, for Standard and Power", () => {
    expect(shown(NONE)).toEqual(BEFORE);
    expect(shown(NONE, { depth: "power", devMode: false })).toEqual(BEFORE);
  });

  it("leaves the learning tools and the Map out on Minimal, as teachVisible/mapVisible did", () => {
    const r = resolveNav(WITH_SPARE, NONE, MINIMAL);
    expect(ids(r.shown)).toEqual(["focus", "chat", "calendar", "people", "documents", "mods"]);
    expect(ids(r.dormant)).toEqual(["review", "teach", SPARE]);
    expect(r.hidden).toEqual([]);
  });

  it("adds Dev last, and only in developer mode", () => {
    expect(shown(NONE, { depth: "standard", devMode: true })).toEqual([...BEFORE, "dev"]);
    expect(shown(NONE)).not.toContain("dev");
  });
});

describe("Meetings' tab", () => {
  it("is there only while its mod runs, and no pin brings it back", () => {
    const pinned = { hidden: [], pinned: ["meetings"] };
    for (const p of [NONE, pinned]) {
      expect(ids(resolveNav(CORE_NAV, p, STANDARD).shown)).not.toContain("meetings");
      expect(ids(resolveNav(CORE_NAV, p, STANDARD).hidden)).not.toContain("meetings");
      expect(ids(resolveNav(CORE_NAV, p, { ...MINIMAL, meetings: true }).shown)).toContain(
        "meetings",
      );
    }
  });
});

describe("the Assistant, whose tab moved into Settings", () => {
  it("is no tab any more, also for somebody who had pinned, hidden or moved it", () => {
    for (const kept of [
      NONE,
      { hidden: ["assistant"], pinned: [] },
      { hidden: [], pinned: ["assistant"] },
      { hidden: [], pinned: [], order: ["assistant", "calendar", "chat"] },
    ]) {
      const r = resolveNav(CORE_NAV, kept, STANDARD);
      expect(ids([...r.shown, ...r.hidden, ...r.dormant])).not.toContain("assistant");
      expect(ids(r.shown)).toEqual(expect.arrayContaining(["focus", "chat", "calendar"]));
    }
  });
});

describe("Mail's tab", () => {
  it("comes after Calendar at every Depth, whether an account is linked or not", () => {
    for (const depth of ["min", "standard", "power"] as const) {
      const r = resolveNav(CORE_NAV, NONE, { depth, devMode: false });
      expect(ids(r.shown).slice(2, 5)).toEqual(["calendar", "mail", "people"]);
    }
  });
});

describe("resolveNav: placement", () => {
  it("puts pinned entries first, in pinned order", () => {
    expect(shown({ hidden: [], pinned: ["documents", "calendar"] })).toEqual([
      "documents",
      "calendar",
      "focus",
      "chat",
      "people",
      "review",
      "teach",
      SPARE,
      "mods",
    ]);
  });

  it("drops hidden entries from the sidebar but keeps them to offer", () => {
    const r = resolveNav(WITH_SPARE, { hidden: [SPARE, "chat"], pinned: [] }, STANDARD);
    expect(ids(r.shown)).toEqual([
      "focus",
      "calendar",
      "people",
      "documents",
      "review",
      "teach",
      "mods",
    ]);
    expect(ids(r.hidden)).toEqual(["chat", SPARE]);
  });

  it("lets a pin override a Depth default and a hide alike", () => {
    expect(shown({ hidden: [], pinned: [SPARE] }, MINIMAL)[0]).toBe(SPARE);
    // Both lists naming it (only a hand edit can do that): the rule says a pin shows.
    expect(shown({ hidden: [SPARE], pinned: [SPARE] })[0]).toBe(SPARE);
  });

  it("ignores ids it doesn't know, and repeats", () => {
    const p = {
      hidden: ["mod:atlas.gone", "nope"],
      pinned: ["mod:atlas.gone", "calendar", "calendar"],
    };
    expect(shown(p)).toEqual(["calendar", ...BEFORE.filter((id) => id !== "calendar")]);
  });

  it("never hides an entry that can't hide, whatever is stored", () => {
    expect(shown({ hidden: ["focus"], pinned: [] })[0]).toBe("focus");
    expect(shown({ hidden: ["dev"], pinned: [] }, { depth: "standard", devMode: true })).toContain(
      "dev",
    );
  });

  it("never shows an entry whose capability is off, even pinned", () => {
    const r = resolveNav(WITH_SPARE, { hidden: [], pinned: ["dev"] }, STANDARD);
    expect([...r.shown, ...r.hidden, ...r.dormant].map((e) => e.id)).not.toContain("dev");
  });

  it("appends a mod's entries after PM's own", () => {
    const mod: NavEntryDef = {
      id: "mod:atlas.map",
      label: "Map",
      source: "mod",
      helpId: "mod-atlas.map",
      hideable: true,
      defaultShown: () => true,
    };
    expect(ids(resolveNav([...WITH_SPARE, mod], NONE, STANDARD).shown)).toEqual([
      ...BEFORE,
      "mod:atlas.map",
    ]);
  });
});

// The order a drag (or the menu's Move up / Move down) leaves: the tabs it lists first, as listed,
// then every tab it doesn't list in canonical order.
describe("resolveNav: the user's order", () => {
  const mods = modNavEntries([{ id: "acme.tool", name: "Acme Tool", navTab: "Acme Tool" }]);

  it("draws the tabs it lists first, as it lists them, then the rest in canonical order", () => {
    expect(shown({ hidden: [], pinned: [], order: ["mods", "calendar"] })).toEqual([
      "mods",
      "calendar",
      "focus",
      "chat",
      "people",
      "documents",
      "review",
      "teach",
      SPARE,
    ]);
  });

  it("puts a tab it doesn't list after the ones it does: a mod installed since, Dev turned on", () => {
    const order = ["mods", "focus", "chat", "calendar", "people", "documents", "review", "teach"];
    const r = resolveNav(
      [...WITH_SPARE, ...mods],
      { hidden: [], pinned: [], order },
      { depth: "standard", devMode: true },
    );
    expect(ids(r.shown)).toEqual([...order, SPARE, "dev", "mod:acme.tool"]);
  });

  it("passes over ids it doesn't know, and repeats", () => {
    const order = ["mod:acme.gone", "nope", "people", "people", "focus"];
    expect(shown({ hidden: [], pinned: [], order }).slice(0, 3)).toEqual([
      "people",
      "focus",
      "chat",
    ]);
  });

  it("still draws the pinned tabs first, in pinned order", () => {
    const p = { hidden: [], pinned: ["documents"], order: ["mods", "documents", "calendar"] };
    expect(shown(p).slice(0, 4)).toEqual(["documents", "mods", "calendar", "focus"]);
  });

  it("keeps a hidden or dormant tab's slot, so it comes back where it was", () => {
    const order = ["review", "teach", "documents", "focus", "chat", "calendar", "people"];
    const hidden = { hidden: ["documents"], pinned: [], order };
    expect(shown(hidden)).toEqual([
      "review",
      "teach",
      "focus",
      "chat",
      "calendar",
      "people",
      SPARE,
      "mods",
    ]);
    expect(ids(resolveNav(WITH_SPARE, hidden, STANDARD).hidden)).toEqual(["documents"]);
    const back = showEntry(hidden, "documents", WITH_SPARE, STANDARD);
    expect(shown(back).slice(0, 3)).toEqual(["review", "teach", "documents"]);
    // Glance leaves the learning tools out, and the rest keep their order around the gap.
    expect(shown(back, MINIMAL).slice(0, 2)).toEqual(["documents", "focus"]);
  });
});

describe("the learning tools", () => {
  it("pin, hide and show as one", () => {
    const pinned = pinEntry(NONE, "teach", WITH_SPARE);
    expect(pinned.pinned).toEqual(["review", "teach"]);
    const hidden = hideEntry(pinned, "review", WITH_SPARE);
    expect(hidden).toEqual({ hidden: ["review", "teach"], pinned: [] });
    expect(showEntry(hidden, "teach", WITH_SPARE, STANDARD)).toEqual(NONE);
    expect(unpinEntry(pinned, "review", WITH_SPARE)).toEqual(NONE);
  });

  it("keep teachVisible's meaning: shown at Standard, gone when hidden or on Minimal", () => {
    expect(learningToolsShown(resolveNav(WITH_SPARE, NONE, STANDARD))).toBe(true);
    expect(learningToolsShown(resolveNav(WITH_SPARE, NONE, MINIMAL))).toBe(false);
    const hidden = hideEntry(NONE, "teach", WITH_SPARE);
    expect(learningToolsShown(resolveNav(WITH_SPARE, hidden, STANDARD))).toBe(false);
    const shownOnMinimal = showEntry(NONE, "review", WITH_SPARE, MINIMAL);
    expect(learningToolsShown(resolveNav(WITH_SPARE, shownOnMinimal, MINIMAL))).toBe(true);
  });
});

describe("placement changes", () => {
  it("pins after what's already pinned, and pinning un-hides", () => {
    const p = pinEntry({ hidden: [SPARE], pinned: ["calendar"] }, SPARE, WITH_SPARE);
    expect(p).toEqual({ hidden: [], pinned: ["calendar", SPARE] });
    // Pinning again changes nothing.
    expect(pinEntry(p, SPARE, WITH_SPARE)).toEqual(p);
  });

  it("unpins on hide, or the pin would keep it showing", () => {
    expect(hideEntry({ hidden: [], pinned: [SPARE] }, SPARE, WITH_SPARE)).toEqual({
      hidden: [SPARE],
      pinned: [],
    });
  });

  it("refuses to hide what can't hide, and leaves unknown ids alone", () => {
    expect(hideEntry(NONE, "focus", WITH_SPARE)).toBe(NONE);
    expect(hideEntry(NONE, "mod:atlas.gone", WITH_SPARE)).toBe(NONE);
    expect(pinEntry(NONE, "nope", WITH_SPARE)).toBe(NONE);
  });

  it("shows by un-hiding where the Depth shows it, and by pinning where it doesn't", () => {
    expect(showEntry({ hidden: [SPARE], pinned: [] }, SPARE, WITH_SPARE, STANDARD)).toEqual(NONE);
    expect(showEntry({ hidden: [SPARE], pinned: [] }, SPARE, WITH_SPARE, MINIMAL)).toEqual({
      hidden: [],
      pinned: [SPARE],
    });
  });

  it("keeps ids it doesn't know, for a mod that may come back", () => {
    const p = { hidden: ["mod:atlas.gone"], pinned: [] };
    expect(hideEntry(p, SPARE, WITH_SPARE).hidden).toEqual(["mod:atlas.gone", SPARE]);
  });

  it("keeps the user's order through a pin, an unpin, a hide, a show and a pilot's landing", () => {
    const order = ["mods", "calendar"];
    const p = { hidden: [], pinned: [], order };
    expect(pinEntry(p, "chat", WITH_SPARE).order).toBe(order);
    expect(unpinEntry({ ...p, pinned: ["chat"] }, "chat", WITH_SPARE).order).toBe(order);
    expect(hideEntry(p, "chat", WITH_SPARE).order).toBe(order);
    expect(showEntry({ ...p, hidden: ["chat"] }, "chat", WITH_SPARE, STANDARD).order).toBe(order);
    expect(placementAfterPilotLanded(p, "atlas.map", "min")).toEqual({
      hidden: ["mod:atlas.map"],
      pinned: [],
      order,
    });
  });
});

// Moving a tab: a drag's drop, or the menu's Move up / Move down. Slots count the tabs that stay.
describe("moveEntry", () => {
  const move = (p: NavPlacement, id: string, slot: NavSlot, ctx: NavContext = STANDARD) =>
    moveEntry(p, WITH_SPARE, ctx, id, slot);
  const rest = (index: number): NavSlot => ({ pinned: false, index });
  const pin = (index: number): NavSlot => ({ pinned: true, index });
  const TWO_PINNED = { hidden: [], pinned: ["calendar", "documents"] };

  it("reorders the tabs that aren't pinned, and writes the whole order", () => {
    const p = move(NONE, "documents", rest(1));
    expect(shown(p)).toEqual([
      "focus",
      "documents",
      "chat",
      "calendar",
      "people",
      "review",
      "teach",
      SPARE,
      "mods",
    ]);
    expect(p).toEqual({
      hidden: [],
      pinned: [],
      // Dev too, though developer mode is off: it keeps a slot for when it comes back.
      order: [
        "focus",
        "documents",
        "chat",
        "calendar",
        "people",
        "review",
        "teach",
        SPARE,
        "mods",
        "dev",
      ],
    });
  });

  it("counts the slots with the moved tab taken out, and its own slot changes nothing", () => {
    // Without Calendar: Focus, Chats, People, Documents… so slot 3 is before Documents.
    expect(shown(move(NONE, "calendar", rest(3))).slice(0, 5)).toEqual([
      "focus",
      "chat",
      "people",
      "calendar",
      "documents",
    ]);
    expect(move(NONE, "calendar", rest(2))).toBe(NONE);
    // Past the end is the end.
    expect(shown(move(NONE, "calendar", rest(99))).slice(-1)).toEqual(["calendar"]);
  });

  it("moves Review and Teach as one, with no slot between them", () => {
    expect(shown(move(NONE, "teach", rest(0))).slice(0, 3)).toEqual(["review", "teach", "focus"]);
    // Without the pair: Focus, Chats, Calendar, People, Documents, Spare… so 5 is where they are.
    expect(move(NONE, "review", rest(5))).toBe(NONE);
    expect(move(NONE, "teach", rest(5))).toBe(NONE);
  });

  it("never puts another tab between Review and Teach: it goes past the pair, away from where it was", () => {
    // Without Chats: Focus, Calendar, People, Documents, Review, Teach… so 5 is between the two.
    // From above, it lands below them.
    expect(shown(move(NONE, "chat", rest(5))).slice(3, 8)).toEqual([
      "documents",
      "review",
      "teach",
      "chat",
      SPARE,
    ]);
    // From below (Mods, without which Review and Teach are 5 and 6), above them.
    expect(shown(move(NONE, "mods", rest(6))).slice(3, 8)).toEqual([
      "people",
      "documents",
      "mods",
      "review",
      "teach",
    ]);
    // The same in the pinned group.
    const p = { hidden: [], pinned: ["review", "teach", "calendar"] };
    expect(move(p, "calendar", pin(1)).pinned).toEqual(["calendar", "review", "teach"]);
    expect(move(p, "documents", pin(1)).pinned).toEqual([
      "documents",
      "review",
      "teach",
      "calendar",
    ]);
  });

  it("puts back a tab already between Review and Teach when it is dropped where it is", () => {
    // Glance: the stand-in shows only because it is pinned, so a drop below the line puts it back.
    // It was left between the pinned pair before that was refused; the put-back must not move it.
    const p = { hidden: [], pinned: ["review", SPARE, "teach"] };
    expect(move(p, SPARE, rest(0), MINIMAL)).toBe(p);
    expect(move(p, SPARE, pin(1), MINIMAL)).toBe(p);
  });

  it("joins Review and Teach when another tab had parted them, even dropped where they are", () => {
    // A placement from before a tab couldn't land between them.
    const split = {
      hidden: [],
      pinned: [],
      order: ["focus", "chat", "calendar", "people", "documents", "review", SPARE, "teach", "mods"],
    };
    // Review where it is (five tabs above it): the pair lands there, above the stand-in.
    expect(shown(move(split, "review", rest(5))).slice(4)).toEqual([
      "documents",
      "review",
      "teach",
      SPARE,
      "mods",
    ]);
    // Teach where it is (six above it, the stand-in counted): the pair lands below the stand-in.
    expect(shown(move(split, "teach", rest(6))).slice(4)).toEqual([
      "documents",
      SPARE,
      "review",
      "teach",
      "mods",
    ]);
    // Together already, the same drop is still no move.
    expect(move(NONE, "review", rest(5))).toBe(NONE);
  });

  it("pins a tab dropped among the pinned ones, at that place", () => {
    expect(move(TWO_PINNED, "people", pin(1)).pinned).toEqual(["calendar", "people", "documents"]);
    expect(move(TWO_PINNED, "people", pin(2)).pinned).toEqual(["calendar", "documents", "people"]);
    expect(shown(move(TWO_PINNED, "people", pin(0))).slice(0, 4)).toEqual([
      "people",
      "calendar",
      "documents",
      "focus",
    ]);
  });

  it("unpins a pinned tab dragged below the pinned ones, at that place", () => {
    const p = move(TWO_PINNED, "calendar", rest(2));
    expect(p.pinned).toEqual(["documents"]);
    expect(shown(p).slice(0, 5)).toEqual(["documents", "focus", "chat", "calendar", "people"]);
    // To the top of the rest: still below the pinned group, and unpinned.
    expect(move(TWO_PINNED, "documents", rest(0)).pinned).toEqual(["calendar"]);
  });

  it("reorders inside the pinned group without touching the rest's order", () => {
    const p = move(TWO_PINNED, "documents", pin(0));
    expect(p).toEqual({ hidden: [], pinned: ["documents", "calendar"] });
  });

  it("only reorders while nothing is pinned: the top of the list is the top of the rest", () => {
    const p = move(NONE, "documents", pin(0));
    expect(p.pinned).toEqual([]);
    expect(shown(p)[0]).toBe("documents");
  });

  it("puts a tab that shows only because it's pinned back when dropped below the line", () => {
    // Glance leaves the learning tools out; "Show" pinned them back. A drop that misses the pinned
    // group is no move at all: it neither unpins them (they'd vanish) nor sends them to its end.
    const p = pinEntry(showEntry(NONE, "teach", WITH_SPARE, MINIMAL), "calendar", WITH_SPARE);
    expect(p.pinned).toEqual(["review", "teach", "calendar"]);
    expect(move(p, "review", rest(2), MINIMAL)).toBe(p);
    expect(shown(p, MINIMAL)).toContain("teach");
    // Inside the group it still moves.
    expect(move(p, "review", pin(1), MINIMAL).pinned).toEqual(["calendar", "review", "teach"]);
  });

  it("leaves the tabs it can't see where they are in the order", () => {
    // Documents hidden, Dev off and a mod not installed here: all three keep their slots.
    const p = {
      hidden: ["documents"],
      pinned: [],
      order: ["mods", "dev", "documents", "mod:acme.gone", "focus", "chat", "calendar", "people"],
    };
    const moved = move(p, "calendar", rest(1));
    expect(moved.order).toEqual([
      "mods",
      "dev",
      "documents",
      "mod:acme.gone",
      "calendar",
      "focus",
      "chat",
      "people",
      "review",
      "teach",
      SPARE,
    ]);
    const back = showEntry(moved, "documents", WITH_SPARE, STANDARD);
    expect(shown(back, { depth: "standard", devMode: true }).slice(0, 4)).toEqual([
      "mods",
      "dev",
      "documents",
      "calendar",
    ]);
  });

  it("drops the order once every tab is back where it started", () => {
    const p = move(NONE, "documents", rest(0));
    // Without Documents: Focus, Chats, Calendar, People, Review… so 4 is its own place.
    const back = move(p, "documents", rest(4));
    expect(back).toEqual(NONE);
    expect(back).not.toHaveProperty("order");
    expect(navPlacementIsDefault(back)).toBe(true);
  });

  it("drops the remembered slot of an id PM doesn't know with the rest of a canonical order", () => {
    // Decided: an order that puts every known tab in canonical order is no order at all, so Reset
    // has nothing to undo; the slot a since-uninstalled mod's tab had goes with it.
    const p = { hidden: [], pinned: [], order: ["documents", "mod:acme.gone"] };
    const back = move(p, "documents", rest(4));
    expect(back).not.toHaveProperty("order");
    expect(navPlacementIsDefault(back)).toBe(true);
  });

  it("un-hides what it places, and moves nothing the sidebar doesn't show", () => {
    // Only a hand edit has a tab pinned and hidden both; dropped below the pinned ones, it stays.
    const p = move({ hidden: [SPARE], pinned: [SPARE] }, SPARE, rest(0));
    expect(p.hidden).toEqual([]);
    expect(shown(p)[0]).toBe(SPARE);
    const hidden = { hidden: [SPARE], pinned: [] };
    expect(move(hidden, SPARE, rest(0))).toBe(hidden);
    expect(move(NONE, "nope", rest(0))).toBe(NONE);
  });
});

describe("dropSlot and navSlotAt: where a drop lands", () => {
  it("counts the marks above the pointer", () => {
    expect(dropSlot([10, 30, 50], 5)).toBe(0);
    expect(dropSlot([10, 30, 50], 10)).toBe(0);
    expect(dropSlot([10, 30, 50], 31)).toBe(2);
    expect(dropSlot([10, 30, 50], 99)).toBe(3);
    expect(dropSlot([], 5)).toBe(0);
  });

  it("reads the line between the pinned tabs and the rest as a mark of its own", () => {
    const frame = navMoveFrame(
      WITH_SPARE,
      { hidden: [], pinned: ["calendar", "documents"] },
      STANDARD,
      "people",
    )!;
    expect(frame.from).toEqual({ pinned: false, index: 2 });
    // Marks: Calendar, Documents, the line, Focus, Chats, Review, Teach, Spare, Mods.
    expect(navSlotAt(frame, 0)).toEqual({ pinned: true, index: 0 });
    expect(navSlotAt(frame, 2)).toEqual({ pinned: true, index: 2 });
    expect(navSlotAt(frame, 3)).toEqual({ pinned: false, index: 0 });
    expect(navSlotAt(frame, 9)).toEqual({ pinned: false, index: 6 });
    // Between Review and Teach is no slot: People came from above, so past them.
    expect(navSlotAt(frame, 6)).toEqual({ pinned: false, index: 4 });
  });

  it("has no line while nothing is pinned, and one while only the moved tab is", () => {
    const none = navMoveFrame(WITH_SPARE, NONE, STANDARD, "documents")!;
    expect(none.pinGroup).toBe(false);
    expect(navSlotAt(none, 0)).toEqual({ pinned: false, index: 0 });
    const alone = navMoveFrame(
      WITH_SPARE,
      { hidden: [], pinned: ["documents"] },
      STANDARD,
      "documents",
    )!;
    expect(alone.pinGroup).toBe(true);
    expect(navSlotAt(alone, 0)).toEqual({ pinned: true, index: 0 });
    expect(navSlotAt(alone, 1)).toEqual({ pinned: false, index: 0 });
  });

  it("holds a tab that shows only because it's pinned above the line", () => {
    const p = { hidden: [], pinned: ["review", "teach", "calendar"] };
    const frame = navMoveFrame(WITH_SPARE, p, MINIMAL, "teach")!;
    expect(frame.canUnpin).toBe(false);
    expect(frame.name).toBe("Review and Teach");
    // Below the line it is put back where it is (the head of the group), not sent to its end.
    expect(navSlotAt(frame, 5)).toEqual({ pinned: true, index: 0 });
    expect(navSlotAt(frame, 5)).toEqual(frame.from);
  });

  it("has no frame for a tab the sidebar doesn't show", () => {
    expect(navMoveFrame(WITH_SPARE, NONE, STANDARD, "dev")).toBeNull();
    expect(navMoveFrame(WITH_SPARE, NONE, MINIMAL, "review")).toBeNull();
  });
});

describe("isReachable and isActiveEntry", () => {
  it("keeps a hidden tab reachable, and drops one that's gone", () => {
    const hidden = resolveNav(WITH_SPARE, { hidden: [SPARE], pinned: [] }, STANDARD);
    expect(isReachable(SPARE, WITH_SPARE, hidden, true)).toBe(true);
    expect(isReachable("teach", WITH_SPARE, resolveNav(WITH_SPARE, NONE, MINIMAL), true)).toBe(
      false,
    );
    expect(isReachable("dev", WITH_SPARE, resolveNav(WITH_SPARE, NONE, STANDARD), true)).toBe(
      false,
    );
    expect(
      isReachable(
        "dev",
        WITH_SPARE,
        resolveNav(WITH_SPARE, NONE, { depth: "min", devMode: true }),
        true,
      ),
    ).toBe(true);
  });

  it("always allows a view with no entry, and never a mod tab that isn't there", () => {
    const r = resolveNav(WITH_SPARE, NONE, MINIMAL);
    expect(isReachable("project", WITH_SPARE, r, true)).toBe(true);
    expect(isReachable("mod:atlas.map", WITH_SPARE, r, true)).toBe(false);
  });

  it("keeps a mod's tab while the mods haven't been read, but never one of PM's own that is gone", () => {
    // The store re-opening empties the rows until the new read lands; the tab is unknown, not gone.
    const r = resolveNav(WITH_SPARE, NONE, MINIMAL);
    expect(isReachable("mod:atlas.map", WITH_SPARE, r, false)).toBe(true);
    expect(isReachable("teach", WITH_SPARE, r, false)).toBe(false);
  });

  it("lights Focus for an open project", () => {
    const focus = WITH_SPARE.find((e) => e.id === "focus")!;
    expect(isActiveEntry(focus, "project")).toBe(true);
    expect(isActiveEntry(focus, "chat")).toBe(false);
  });
});

describe("the Pinboard's tab since it became a mod", () => {
  const PINBOARD_ROW = { id: "atlas.pinboard", name: "Pinboard", navTab: "Pinboard" };

  it("is a mod tab, and PM has no tab of its own by that old name", () => {
    expect(PINBOARD_VIEW).toBe("mod:atlas.pinboard");
    expect(CORE_NAV.map((e) => e.id as string)).not.toContain("pinboard");
  });

  it("can be opened from a Calendar dot whether its row is a pending placeholder or a landed one", () => {
    // `pending` is the placeholder for a mod PM is still installing. A paused or a waiting-for-you
    // mod is a landed row with the same `navTab` (its panel says why); an entry takes no standing,
    // so the placeholder, `pending: false` and a row with no `pending` field cover the shapes.
    for (const pending of [true, false, undefined]) {
      const entries = [...CORE_NAV, ...modNavEntries([{ ...PINBOARD_ROW, pending }])];
      const resolved = resolveNav(entries, NONE, STANDARD);
      expect(isReachable(PINBOARD_VIEW, entries, resolved, true), String(pending)).toBe(true);
    }
  });

  it("sends a Calendar dot to Focus when there is no row at all (a new user who never installed it)", () => {
    const resolved = resolveNav(CORE_NAV, NONE, STANDARD);
    expect(isReachable(PINBOARD_VIEW, CORE_NAV, resolved, true)).toBe(false);
  });
});

describe("navigateTarget: what the main window does with the pop-out's link", () => {
  it("opens the Calendar, a named project and a mod's tab", () => {
    expect(navigateTarget("calendar")).toEqual({ kind: "view", view: "calendar" });
    expect(navigateTarget("meetings")).toEqual({ kind: "view", view: "meetings" });
    expect(navigateTarget("project", "Atlas")).toEqual({ kind: "project", project: "Atlas" });
    expect(navigateTarget("mod:atlas.pinboard")).toEqual({
      kind: "view",
      view: "mod:atlas.pinboard",
    });
  });

  it("reads the old `pinboard` view as the Pinboard's tab", () => {
    expect(navigateTarget("pinboard")).toEqual({ kind: "view", view: PINBOARD_VIEW });
  });

  it("opens a person by their people uid, and the People tab with no one named", () => {
    const uid = "0123456789abcdef0123456789abcdef";
    expect(navigateTarget("people", undefined, uid)).toEqual({ kind: "person", uid });
    expect(navigateTarget("people")).toEqual({ kind: "view", view: "people" });
    // A project on a people link is not read: only the person is.
    expect(navigateTarget("people", "Atlas", uid)).toEqual({ kind: "person", uid });
  });

  it("refuses a person whose uid is not the shape of one, instead of opening the bare tab", () => {
    for (const bad of [
      "",
      "abc",
      "0123456789ABCDEF0123456789ABCDEF",
      "0123456789abcdef0123456789abcdeg",
      "0123456789abcdef0123456789abcdef0",
      " 0123456789abcdef0123456789abcdef",
      "../../etc/passwd",
    ]) {
      expect(navigateTarget("people", undefined, bad), bad).toBeNull();
    }
    // A person with any other view is not a link at all.
    expect(navigateTarget("calendar", undefined, "0123456789abcdef0123456789abcdef")).toEqual({
      kind: "view",
      view: "calendar",
    });
  });

  it("asks a question that came with the chat, and opens no chat without one", () => {
    expect(navigateTarget("chat", undefined, undefined, " What is due? ")).toEqual({
      kind: "ask",
      question: "What is due?",
    });
    expect(navigateTarget("chat")).toBeNull();
    expect(navigateTarget("chat", undefined, undefined, "  ")).toBeNull();
    // Beside any other view it is not read.
    expect(navigateTarget("calendar", undefined, undefined, "What is due?")).toEqual({
      kind: "view",
      view: "calendar",
    });
  });

  it("refuses a project with no name, a bad mod id, a path and any other view", () => {
    expect(navigateTarget("project")).toBeNull();
    expect(navigateTarget("project", "")).toBeNull();
    expect(navigateTarget("mod:Atlas.pinboard")).toBeNull();
    expect(navigateTarget("mod:atlas")).toBeNull();
    expect(navigateTarget("mod:atlas.pinboard/../x")).toBeNull();
    expect(navigateTarget("/etc/passwd")).toBeNull();
    // Views that exist but are not the pop-out's to open (Dev is gated, Mods is a core route).
    for (const view of ["dev", "mods", "documents", "focus", "", "Calendar", "graph"]) {
      expect(navigateTarget(view), view).toBeNull();
    }
  });
});

describe("the Mods tab", () => {
  it("is always shown: at every Depth, whatever is stored, and it can't be hidden", () => {
    expect(shown(NONE)).toContain("mods");
    expect(shown(NONE, MINIMAL)).toContain("mods");
    expect(shown({ hidden: ["mods"], pinned: [] })).toContain("mods");
    expect(WITH_SPARE.find((e) => e.id === "mods")?.hideable).toBe(false);
    expect(hideEntry(NONE, "mods", WITH_SPARE)).toEqual(NONE);
  });

  it("can be pinned, like any tab", () => {
    expect(shown({ hidden: [], pinned: ["mods"] })[0]).toBe("mods");
  });
});

describe("mods' own tabs", () => {
  const row = (id: string, navTab: string | null, name = "A Mod") => ({ id, name, navTab });

  it("gives each installed mod that names a tab an entry, after PM's own", () => {
    const entries = modNavEntries([row("acme.tool", "Acme Tool"), row("acme.quiet", null)]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "mod:acme.tool",
      label: "Acme Tool",
      source: "mod",
      hideable: true,
    });
    expect(entries[0].defaultShown("min")).toBe(true);
    expect(ids(resolveNav([...WITH_SPARE, ...entries], NONE, STANDARD).shown)).toEqual([
      ...BEFORE,
      "mod:acme.tool",
    ]);
  });

  it("points every one at the one help entry that exists", () => {
    for (const entry of modNavEntries([row("acme.a", "A"), row("acme.b", "B")])) {
      expect(entry.helpId).toBe(MOD_TAB_HELP_ID);
      expect(HELP[entry.helpId]).toBeDefined();
    }
  });

  it("gives a mod whose files are missing no tab, and hands back its place when they return", () => {
    const tool = row("acme.tool", "Acme Tool");
    const entriesFor = (kind: "running" | "files-missing") => [
      ...CORE_NAV,
      ...modNavEntries([{ ...tool, state: { kind } as ModStanding }]),
    ];
    const there = entriesFor("running");
    const gone = entriesFor("files-missing");
    const mine: NavPlacement = { hidden: [], pinned: [], order: ["mods", "mod:acme.tool"] };

    for (const placement of [mine, { hidden: ["mod:acme.tool"], pinned: [] }]) {
      const resolved = resolveNav(gone, placement, STANDARD);
      const anywhere = [...resolved.shown, ...resolved.hidden, ...resolved.dormant];
      expect(ids(anywhere)).not.toContain("mod:acme.tool");
      // A link to it still lands on its panel, which says what is missing.
      expect(isReachable("mod:acme.tool", gone, resolved, true)).toBe(true);
    }

    // Moving another tab meanwhile, then putting it back, forgets nothing about this one.
    const at = navMoveFrame(gone, mine, STANDARD, "calendar")!.from.index;
    const moved = moveEntry(mine, gone, STANDARD, "calendar", { pinned: false, index: 0 });
    const back = moveEntry(moved, gone, STANDARD, "calendar", { pinned: false, index: at });
    expect(ids(resolveNav(there, back, STANDARD).shown)).toEqual(
      ids(resolveNav(there, mine, STANDARD).shown),
    );
  });

  it("keeps a steady order (by label, then id) and one entry per mod", () => {
    const entries = modNavEntries([
      row("acme.zed", "Beta"),
      row("acme.one", "Alpha"),
      row("acme.dup", "Alpha"),
      row("acme.dup", "Other"),
    ]);
    expect(ids(entries)).toEqual(["mod:acme.dup", "mod:acme.one", "mod:acme.zed"]);
  });

  it("leaves out an id the grammar wouldn't allow, which couldn't be pinned or hidden", () => {
    expect(modNavEntries([row("../x", "X"), row("Acme.Tool", "X"), row("nodot", "X")])).toEqual([]);
  });

  it("cleans the name a mod chose: control and format characters go, spaces collapse", () => {
    expect(modTabLabel("  Acme‮  Tool\n\t2 ", "x")).toBe("Acme Tool 2");
    expect(modTabLabel("​\u0007", "Fallback Name")).toBe("Fallback Name");
    expect(modTabLabel(null, "  Only name ")).toBe("Only name");
    expect(modTabLabel("​", "‮")).toBe("Mod");
  });

  it("holds the name to one line's length, by characters rather than code units", () => {
    const long = "x".repeat(MOD_TAB_LABEL_MAX + 10);
    const cut = modTabLabel(long, "n");
    expect(Array.from(cut)).toHaveLength(MOD_TAB_LABEL_MAX);
    expect(cut.endsWith("…")).toBe(true);
    // A name exactly at the limit is untouched, and an emoji counts as one character.
    expect(modTabLabel("y".repeat(MOD_TAB_LABEL_MAX), "n")).toBe("y".repeat(MOD_TAB_LABEL_MAX));
    const emoji = "😀".repeat(MOD_TAB_LABEL_MAX);
    expect(modTabLabel(emoji, "n")).toBe(emoji);
  });

  it("cuts a run of stacked combining marks, which would paint over the row beside the tab", () => {
    const stacked = `A${MARK_ABOVE.repeat(39)}`;
    expect(modTabLabel(stacked, "n")).toBe(`A${MARK_ABOVE.repeat(3)}`);
    // Ordinary accents, and a letter with a few of them, are left alone.
    expect(modTabLabel(`e${ACUTE}cole`, "n")).toBe(`e${ACUTE}cole`);
  });

  it("keeps a hidden mod tab reachable, and drops one that is gone", () => {
    const entries = [...WITH_SPARE, ...modNavEntries([row("acme.tool", "Acme Tool")])];
    const hidden = resolveNav(entries, { hidden: ["mod:acme.tool"], pinned: [] }, STANDARD);
    expect(ids(hidden.hidden)).toEqual(["mod:acme.tool"]);
    expect(isReachable("mod:acme.tool", entries, hidden, true)).toBe(true);
    // Uninstalled (no row, so no entry): back to Focus.
    const gone = resolveNav(WITH_SPARE, NONE, STANDARD);
    expect(isReachable("mod:acme.tool", WITH_SPARE, gone, true)).toBe(false);
  });

  it("pins, hides and shows like a core tab", () => {
    const entries = [...WITH_SPARE, ...modNavEntries([row("acme.tool", "Acme Tool")])];
    const pinned = pinEntry(NONE, "mod:acme.tool", entries);
    expect(pinned.pinned).toEqual(["mod:acme.tool"]);
    const hidden = hideEntry(pinned, "mod:acme.tool", entries);
    expect(hidden).toEqual({ hidden: ["mod:acme.tool"], pinned: [] });
    expect(showEntry(hidden, "mod:acme.tool", entries, MINIMAL)).toEqual(NONE);
  });
});

describe("navMenuItems", () => {
  const labels = (items: MenuItem[]) =>
    items.map((i) => (i.kind === "separator" ? "—" : "label" in i ? i.label : "?"));
  const pick = (items: MenuItem[], label: string) => {
    const item = items.find((i) => i.kind !== "separator" && "label" in i && i.label === label);
    if (!item || item.kind === "separator" || item.kind === "swatches") throw new Error(label);
    return item;
  };

  /** The menu without its list of ticks, which the first test below has. */
  const own = (items: MenuItem[]) =>
    labels(items.filter((i) => !("toggle" in i)).filter((i) => i.kind !== "separator"));
  const ticks = (items: MenuItem[]) =>
    items.flatMap((i) =>
      "toggle" in i && i.toggle
        ? [`${i.checked ? "x" : "-"} ${i.label}${i.disabled ? " (fixed)" : ""}`]
        : [],
    );

  it("offers Pin and Hide on a tab, and every tab with a tick", () => {
    const p = { hidden: [SPARE], pinned: [] };
    const items = navMenuItems("calendar", WITH_SPARE, p, STANDARD, () => {});
    expect(own(items)).toEqual(["Pin to the top", "Move up", "Move down", "Hide"]);
    expect(ticks(items)).toEqual([
      "x Focus (fixed)",
      "x Chats",
      "x Calendar",
      "x People",
      "x Documents",
      "x Review and Teach",
      "- Spare",
      "x Mods (fixed)",
    ]);
  });

  it("quotes and marks a mod's tab, so a name like PM's own can't pass for it", () => {
    // A mod may call its tab "Settings" or "Review"; the item then acts on the mod's tab, not PM's.
    const entries = [
      ...WITH_SPARE,
      ...modNavEntries([{ id: "acme.tool", name: "x", navTab: "Review" }]),
    ];
    // Pin and Hide act on the tab under the pointer and name nothing; Show names what comes back.
    const items = navMenuItems("mod:acme.tool", entries, NONE, STANDARD, () => {});
    expect(own(items)).toEqual(["Pin to the top", "Move up", "Move down", "Hide"]);
    const hidden = { hidden: ["mod:acme.tool"], pinned: [] };
    expect(ticks(navMenuItems(null, entries, hidden, STANDARD, () => {}))).toContain(
      "- “Review” (mod)",
    );
    // PM's own tabs are named as they always were.
    expect(own(navMenuItems("review", entries, NONE, STANDARD, () => {}))).toEqual([
      "Pin Review and Teach to the top",
      "Move Review and Teach up",
      "Move Review and Teach down",
      "Hide Review and Teach",
    ]);
  });

  it("names both learning tools, and offers them back as one line", () => {
    expect(own(navMenuItems("review", WITH_SPARE, NONE, STANDARD, () => {}))).toEqual([
      "Pin Review and Teach to the top",
      "Move Review and Teach up",
      "Move Review and Teach down",
      "Hide Review and Teach",
    ]);
    expect(ticks(navMenuItems("focus", WITH_SPARE, NONE, MINIMAL, () => {}))).toEqual(
      expect.arrayContaining(["- Review and Teach", "- Spare"]),
    );
  });

  it("offers Unpin on a pinned tab, and no Hide where it can't hide", () => {
    const p = { hidden: [], pinned: ["focus"] };
    expect(own(navMenuItems("focus", WITH_SPARE, p, STANDARD, () => {}))).toEqual([
      "Unpin",
      "Move up",
      "Move down",
    ]);
  });

  it("hands the new placement to apply", () => {
    const applied: NavPlacement[] = [];
    const apply = (next: NavPlacement) => void applied.push(next);
    pick(navMenuItems(SPARE, WITH_SPARE, NONE, STANDARD, apply), "Hide").onSelect();
    expect(applied[0]).toEqual({ hidden: [SPARE], pinned: [] });
    // From the empty part of the list, on Glance: showing the hidden Map pins it.
    pick(navMenuItems(null, WITH_SPARE, applied[0], MINIMAL, apply), "Spare").onSelect();
    expect(applied[1]).toEqual({ hidden: [], pinned: [SPARE] });
  });

  it("has the ticks alone for the empty part of the list, in the user's order", () => {
    const p = { hidden: ["chat"], pinned: ["people"], order: ["documents", "focus"] };
    const items = navMenuItems(null, WITH_SPARE, p, STANDARD, () => {});
    expect(own(items)).toEqual([]);
    // A pin doesn't move its row: ticking a tab may pin it, and the rows must stay put.
    expect(ticks(items).slice(0, 5)).toEqual([
      "x Documents",
      "x Focus (fixed)",
      "- Chats",
      "x Calendar",
      "x People",
    ]);
  });

  it("keeps a tab's own rows, greyed, once it is hidden with the menu open", () => {
    const p = { hidden: ["calendar"], pinned: [] };
    const items = navMenuItems("calendar", WITH_SPARE, p, STANDARD, () => {});
    expect(own(items)).toEqual(["Pin to the top", "Move up", "Move down", "Hide"]);
    for (const label of own(items)) expect(pick(items, label).disabled).toBe(true);
  });

  it("offers Move up and Move down inside the tab's own group, greyed at its ends", () => {
    const p = { hidden: [], pinned: ["calendar", "documents"] };
    const item = (id: string, label: string) =>
      pick(
        navMenuItems(id, WITH_SPARE, p, STANDARD, () => {}),
        label,
      );
    expect(item("calendar", "Move up").disabled).toBe(true);
    expect(item("calendar", "Move down").disabled).toBe(false);
    // The ends of the pinned group: a step never unpins (Unpin does that).
    expect(item("documents", "Move down").disabled).toBe(true);
    expect(item("focus", "Move up").disabled).toBe(true);
    expect(item("chat", "Move up").disabled).toBe(false);
    expect(item("mods", "Move down").disabled).toBe(true);
    // Greyed everywhere while the installed mods are unread.
    const why = navMovesBlocked(false, false)!;
    const unread = navMenuItems("chat", WITH_SPARE, p, STANDARD, () => {}, why);
    expect(pick(unread, "Move up").disabled).toBe(true);
    expect(pick(unread, "Move down").disabled).toBe(true);
    // And says why, as a greyed line under them, so the grey doesn't read as broken.
    expect(labels(unread)).toEqual(expect.arrayContaining(["Move up", "Move down", why, "Hide"]));
    expect(pick(unread, why).disabled).toBe(true);
    expect(labels(navMenuItems("chat", WITH_SPARE, p, STANDARD, () => {}))).not.toContain(why);
  });

  it("steps over Review and Teach as one, never into the middle of the pair", () => {
    const applied: NavPlacement[] = [];
    const apply = (next: NavPlacement) => void applied.push(next);
    pick(navMenuItems("documents", WITH_SPARE, NONE, STANDARD, apply), "Move down").onSelect();
    expect(shown(applied[0]).slice(4, 8)).toEqual(["review", "teach", "documents", SPARE]);
    pick(navMenuItems(SPARE, WITH_SPARE, NONE, STANDARD, apply), "Move up").onSelect();
    expect(shown(applied[1]).slice(4, 8)).toEqual(["documents", SPARE, "review", "teach"]);
  });

  it("words the wait for the mods one way when they're loading and another when the read failed", () => {
    expect(navMovesBlocked(true, false)).toBeNull();
    expect(navMovesBlocked(true, true)).toBeNull();
    expect(navMovesBlocked(false, false)).toMatch(/once the installed mods are read/);
    expect(navMovesBlocked(false, true)).toMatch(/couldn't read the installed mods/);
  });

  it("moves a step, and says which tab moved", () => {
    const applied: [NavPlacement, string | undefined][] = [];
    const apply = (next: NavPlacement, moved?: string) => void applied.push([next, moved]);
    pick(navMenuItems("calendar", WITH_SPARE, NONE, STANDARD, apply), "Move up").onSelect();
    expect(shown(applied[0][0]).slice(0, 3)).toEqual(["focus", "calendar", "chat"]);
    expect(applied[0][1]).toBe("calendar");
    pick(
      navMenuItems("teach", WITH_SPARE, applied[0][0], STANDARD, apply),
      "Move Review and Teach down",
    ).onSelect();
    expect(shown(applied[1][0]).slice(-4)).toEqual([SPARE, "review", "teach", "mods"]);
    expect(applied[1][1]).toBe("teach");
    // Pin and Hide name no tab: nothing to give focus back to.
    pick(navMenuItems("calendar", WITH_SPARE, NONE, STANDARD, apply), "Hide").onSelect();
    expect(applied[2][1]).toBeUndefined();
  });
});

describe("help", () => {
  it("has an entry for every core tab", () => {
    for (const entry of CORE_NAV) expect(HELP[entry.helpId], entry.helpId).toBeDefined();
  });
});

describe("stored placement", () => {
  beforeEach(() => localStorage.clear());

  it("reads defensively: anything malformed is nothing chosen", () => {
    for (const raw of [null, "", "{", "[]", "null", '"x"', '{"hidden":"review"}']) {
      expect(parsePlacement(raw), String(raw)).toEqual(NONE);
    }
    expect(
      parsePlacement(
        '{"hidden":["review",3,"project","nope","review"],"pinned":["mod:atlas.map"]}',
      ),
    ).toEqual({ hidden: ["review"], pinned: ["mod:atlas.map"] });
  });

  it("forgets an uninstalled mod's tab, and nothing else", () => {
    writeNavPlacement({
      hidden: ["review", "mod:acme.tool"],
      pinned: ["mod:acme.tool", "mod:acme.other", "documents"],
    });
    forgetNavTab("mod:acme.tool");
    expect(readNavPlacement("standard")).toEqual({
      hidden: ["review"],
      pinned: ["mod:acme.other", "documents"],
    });
    // Nothing stored, or nothing about it: nothing is written.
    localStorage.clear();
    forgetNavTab("mod:acme.tool");
    expect(localStorage.getItem(NAV_PLACEMENT_KEY)).toBeNull();
    writeNavPlacement({ hidden: ["review"], pinned: [] });
    const before = localStorage.getItem(NAV_PLACEMENT_KEY);
    forgetNavTab("mod:acme.tool");
    expect(localStorage.getItem(NAV_PLACEMENT_KEY)).toBe(before);
  });

  it("keeps only strings that could name a tab", () => {
    expect(isNavIdShape("calendar")).toBe(true);
    expect(isNavIdShape("mod:atlas.map")).toBe(true);
    expect(isNavIdShape("project")).toBe(false);
    expect(isNavIdShape("mod:Atlas.map")).toBe(false);
    expect(isNavIdShape("mod:map")).toBe(false);
    expect(isNavIdShape("mod:atlas.map/../x")).toBe(false);
  });

  it("caps what a stored value can hold", () => {
    const many = Array.from({ length: 500 }, (_, i) => `mod:atlas.m${i}`);
    expect(parsePlacement(JSON.stringify({ hidden: many, pinned: [] })).hidden).toHaveLength(64);
    expect(
      parsePlacement(JSON.stringify({ hidden: [], pinned: [], order: many })).order,
    ).toHaveLength(64);
  });

  it("reads the order as defensively, and an empty one as none", () => {
    expect(
      parsePlacement('{"hidden":[],"pinned":[],"order":["mods",3,"project","graph","mods"]}'),
    ).toEqual({ hidden: [], pinned: [], order: ["mods", "mod:atlas.map"] });
    for (const order of ["[]", '"mods"', "null", "[3]"]) {
      const p = parsePlacement(`{"hidden":[],"pinned":[],"order":${order}}`);
      expect(p, order).toEqual(NONE);
      expect(p, order).not.toHaveProperty("order");
    }
  });

  it("writes the order, counts it as something to reset, and resets it", () => {
    writeNavPlacement({ hidden: [], pinned: [], order: ["mods", "focus"] });
    const read = readNavPlacement("standard");
    expect(read).toEqual({ hidden: [], pinned: [], order: ["mods", "focus"] });
    // An order alone is a change: Reset sidebar placement and Reset General are offered for it.
    expect(navPlacementIsDefault(read)).toBe(false);
    resetNavPlacement();
    expect(localStorage.getItem(NAV_PLACEMENT_KEY)).toBeNull();
    expect(navPlacementIsDefault(readNavPlacement("standard"))).toBe(true);
    // A placement nobody reordered is stored exactly as it always was.
    writeNavPlacement({ hidden: ["review"], pinned: [], order: [] });
    expect(localStorage.getItem(NAV_PLACEMENT_KEY)).toBe('{"hidden":["review"],"pinned":[]}');
  });

  it("forgets an uninstalled mod's tab in the order too", () => {
    writeNavPlacement({ hidden: [], pinned: [], order: ["mod:acme.tool", "calendar"] });
    forgetNavTab("mod:acme.tool");
    expect(readNavPlacement("standard")).toEqual({ hidden: [], pinned: [], order: ["calendar"] });
    // An order left empty is no order.
    writeNavPlacement({ hidden: [], pinned: [], order: ["mod:acme.tool"] });
    forgetNavTab("mod:acme.tool");
    expect(localStorage.getItem(NAV_PLACEMENT_KEY)).toBe('{"hidden":[],"pinned":[]}');
  });

  it("writes, reads back and resets", () => {
    expect(navPlacementIsDefault(readNavPlacement("standard"))).toBe(true);
    writeNavPlacement({ hidden: ["review"], pinned: ["documents"] });
    const read = readNavPlacement("standard");
    expect(read).toEqual({ hidden: ["review"], pinned: ["documents"] });
    // The same object while nothing changes: useSyncExternalStore loops on a fresh one.
    expect(readNavPlacement("standard")).toBe(read);
    resetNavPlacement();
    expect(localStorage.getItem(NAV_PLACEMENT_KEY)).toBeNull();
    expect(navPlacementIsDefault(readNavPlacement("standard"))).toBe(true);
  });

  it("tells a still-mounted sidebar about every write", () => {
    let heard = 0;
    const listen = () => heard++;
    window.addEventListener("pm:settings-changed", listen);
    writeNavPlacement({ hidden: ["review"], pinned: [] });
    resetNavPlacement();
    window.removeEventListener("pm:settings-changed", listen);
    expect(heard).toBe(2);
  });
});

describe("adopting the old Settings switches", () => {
  beforeEach(() => localStorage.clear());

  it("turns a hide into hidden, whatever the Depth", () => {
    expect(adoptLegacy("hide", "hide", "standard")).toEqual({
      hidden: ["review", "teach", "mod:atlas.map"],
      pinned: [],
    });
    expect(adoptLegacy("hide", null, "min").hidden).toEqual(["review", "teach"]);
  });

  it("pins a show only where the Depth would leave the tab out", () => {
    expect(adoptLegacy("show", "show", "standard")).toEqual(NONE);
    expect(adoptLegacy("show", "show", "min")).toEqual({
      hidden: [],
      pinned: ["review", "teach", "mod:atlas.map"],
    });
  });

  it("reads auto, and anything unknown, as the default", () => {
    expect(adoptLegacy("auto", "auto", "min")).toEqual(NONE);
    expect(adoptLegacy("sideways", null, "standard")).toEqual(NONE);
  });

  it("adopts them once, then forgets them, so a reset can't bring them back", () => {
    localStorage.setItem(LEGACY_TEACH_KEY, "hide");
    localStorage.setItem(LEGACY_MAP_KEY, "show");
    expect(readNavPlacement("min")).toEqual({
      hidden: ["review", "teach"],
      pinned: ["mod:atlas.map"],
    });
    expect(localStorage.getItem(LEGACY_TEACH_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_MAP_KEY)).toBeNull();
    expect(parsePlacement(localStorage.getItem(NAV_PLACEMENT_KEY))).toEqual({
      hidden: ["review", "teach"],
      pinned: ["mod:atlas.map"],
    });
    resetNavPlacement();
    expect(navPlacementIsDefault(readNavPlacement("min"))).toBe(true);
  });

  it("never adopts over a placement already stored", () => {
    writeNavPlacement({ hidden: [], pinned: ["calendar"] });
    localStorage.setItem(LEGACY_TEACH_KEY, "hide");
    expect(readNavPlacement("standard")).toEqual({ hidden: [], pinned: ["calendar"] });
  });
});
