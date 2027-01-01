// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Settings rail with a switched-off feature (Mods spec §2: when off, its UI is gone): the tab
// leaves the rail, and a reader standing on it lands where the way back is.

import { describe, expect, it } from "vitest";

import {
  fallbackTab,
  searchSettings,
  SETTINGS_GROUPS,
  SETTINGS_TABS,
  tabShown,
  visibleGroups,
} from "./registry";

const ids = (groups: ReturnType<typeof visibleGroups>) =>
  groups.flatMap((g) => g.tabs.map((t) => t.id));

describe("the Settings rail and the Local AI switch", () => {
  it("begins with General, then Look, then Accessibility", () => {
    expect(SETTINGS_TABS.slice(0, 3).map((t) => t.id)).toEqual([
      "general",
      "look",
      "accessibility",
    ]);
  });

  it("shows every tab, in order, while Local AI is on", () => {
    expect(ids(visibleGroups(SETTINGS_GROUPS, { localAi: true, apps: true, voice: true }))).toEqual(
      SETTINGS_TABS.map((t) => t.id),
    );
  });

  it("leaves only the Local AI tab out while it is off, keeping the AI group and its order", () => {
    const off = visibleGroups(SETTINGS_GROUPS, { localAi: false, apps: true, voice: true });
    expect(ids(off)).toEqual(SETTINGS_TABS.map((t) => t.id).filter((id) => id !== "localai"));
    const ai = off.find((g) => g.header === "AI");
    expect(ai?.tabs.map((t) => t.id)).toEqual(["ai", "assistant", "search", "voice"]);
    expect(off).toHaveLength(SETTINGS_GROUPS.length);
  });

  it("drops a group whose every tab is switched off, heading and all", () => {
    const groups = [
      { header: "Only local", tabs: SETTINGS_TABS.filter((t) => t.id === "localai") },
      { header: "Other", tabs: SETTINGS_TABS.filter((t) => t.id === "general") },
    ];
    expect(
      visibleGroups(groups, { localAi: false, apps: true, voice: true }).map((g) => g.header),
    ).toEqual(["Other"]);
  });

  it("moves a reader off the vanished tab to AI & Models, where the switch's way back on is", () => {
    expect(
      fallbackTab("localai", SETTINGS_GROUPS, { localAi: false, apps: true, voice: true }),
    ).toBe("ai");
    // A tab that is still shown stays put, and so does Local AI while it is on.
    expect(
      fallbackTab("localai", SETTINGS_GROUPS, { localAi: true, apps: true, voice: true }),
    ).toBe("localai");
    expect(
      fallbackTab("storage", SETTINGS_GROUPS, { localAi: false, apps: true, voice: true }),
    ).toBe("storage");
    expect(tabShown("ai", { localAi: false, apps: true, voice: true })).toBe(true);
  });

  it("falls back to Look when nothing is left in the vanished tab's group", () => {
    const groups = [
      { header: "Only local", tabs: SETTINGS_TABS.filter((t) => t.id === "localai") },
    ];
    expect(fallbackTab("localai", groups, { localAi: false, apps: true, voice: true })).toBe(
      "look",
    );
  });
});

describe("Settings search", () => {
  const all = { localAi: true, apps: true, voice: true };
  const found = (query: string, features = all) =>
    searchSettings(query, features).map((h) => h.section ?? h.tab);

  it("finds a setting by everyday words", () => {
    expect(found("font")).toEqual(expect.arrayContaining(["sec-look-type", "sec-a11y-font"]));
    expect(found("passphrase")).toEqual(
      expect.arrayContaining(["sec-backup-passphrase", "sec-data-data"]),
    );
    expect(found("google")).toContain("sec-connectors-google");
    expect(found("backup")[0]).toBe("backup");
    expect(found("run setup")).toEqual(["sec-general-setup"]);
  });

  it("finds what has moved by its old name", () => {
    expect(found("appearance")).toContain("sec-general-appearance");
    expect(found("theme")).toContain("sec-general-appearance");
    expect(found("MCP")).toEqual(["apps"]);
  });

  it("never offers a page the rail leaves out", () => {
    const none = { localAi: false, apps: false, voice: false };
    expect(found("ollama", none)).toEqual([]);
    expect(found("MCP", none)).toEqual([]);
    expect(found("dictation", none)).toEqual([]);
    expect(found("ollama")).toContain("sec-localai-start");
    expect(found("dictation")).toEqual(["voice"]);
  });

  it("offers the Connectors sections of the grouping in force, not the other's", () => {
    const byKind = { ...all, connectorsBy: "kind" as const };
    expect(found("google")).not.toContain("sec-connectors-mail");
    expect(found("gmail", byKind)).toContain("sec-connectors-mail");
    expect(found("google", byKind)).not.toContain("sec-connectors-google");
    expect(found("folder", byKind)).toContain("sec-connectors-files");
    expect(found("indexing", byKind)).toContain("sec-connectors-speed");
  });

  it("offers PM's language only while more languages are tested, and the switch for it always", () => {
    expect(found("sprache")).toEqual(["sec-dev-languages"]);
    const testing = { localAi: true, apps: true, voice: true, languages: true };
    expect(searchSettings("sprache", testing).map((h) => h.section)).toEqual([
      "sec-general-language",
      "sec-dev-languages",
    ]);
  });

  it("offers nothing for words no setting answers to, or for nothing typed", () => {
    expect(found("aardvark")).toEqual([]);
    expect(found("   ")).toEqual([]);
  });

  it("can name and describe every page and section", () => {
    for (const tab of SETTINGS_TABS) {
      for (const entry of [tab, ...tab.sections]) {
        expect(entry.hint, entry.id).not.toBe("");
        expect(entry.keywords, entry.id).not.toBe("");
      }
    }
  });
});
