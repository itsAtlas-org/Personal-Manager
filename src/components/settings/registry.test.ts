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

describe("the Settings rail and what is switched off", () => {
  const all = { localAi: true, apps: true, voice: true };
  const tab = (id: string) => SETTINGS_TABS.filter((t) => t.id === id);

  it("begins with General, then Look, then Accessibility", () => {
    expect(SETTINGS_TABS.slice(0, 3).map((t) => t.id)).toEqual([
      "general",
      "look",
      "accessibility",
    ]);
  });

  it("shows every tab, in order, while everything is on", () => {
    expect(ids(visibleGroups(SETTINGS_GROUPS, all))).toEqual(SETTINGS_TABS.map((t) => t.id));
  });

  it("keeps AI & Models while Local AI is off: the switch is on that page", () => {
    const off = visibleGroups(SETTINGS_GROUPS, { ...all, localAi: false });
    expect(ids(off)).toEqual(SETTINGS_TABS.map((t) => t.id));
    expect(tabShown("ai", { ...all, localAi: false })).toBe(true);
  });

  it("leaves a switched-off tab out, keeping its group and the order", () => {
    const off = visibleGroups(SETTINGS_GROUPS, { ...all, voice: false });
    expect(ids(off)).toEqual(SETTINGS_TABS.map((t) => t.id).filter((id) => id !== "voice"));
    const ai = off.find((g) => g.header === "AI");
    expect(ai?.tabs.map((t) => t.id)).toEqual(["ai", "assistant", "search"]);
    expect(off).toHaveLength(SETTINGS_GROUPS.length);
  });

  it("drops a group whose every tab is switched off, heading and all", () => {
    const groups = [
      { header: "Only voice", tabs: tab("voice") },
      { header: "Other", tabs: tab("general") },
    ];
    expect(visibleGroups(groups, { ...all, voice: false }).map((g) => g.header)).toEqual(["Other"]);
  });

  it("moves a reader off a vanished tab to the first one left in its group", () => {
    expect(fallbackTab("voice", SETTINGS_GROUPS, { ...all, voice: false })).toBe("ai");
    // A tab that is still shown stays put.
    expect(fallbackTab("voice", SETTINGS_GROUPS, all)).toBe("voice");
    expect(fallbackTab("storage", SETTINGS_GROUPS, { ...all, voice: false })).toBe("storage");
  });

  it("falls back to Look when nothing is left in the vanished tab's group", () => {
    const groups = [{ header: "Only voice", tabs: tab("voice") }];
    expect(fallbackTab("voice", groups, { ...all, voice: false })).toBe("look");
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

  it("never offers a page the rail leaves out, or a section that isn't there", () => {
    const none = { localAi: false, apps: false, voice: false };
    expect(found("MCP", none)).toEqual([]);
    expect(found("dictation", none)).toEqual([]);
    expect(found("dictation")).toEqual(["voice"]);
    // What is about a local model is only there while Local AI is on; the way to turn it on always is.
    const power = ["sec-power-saving", "sec-power-what", "sec-power-more"];
    expect(found("battery", none)).toEqual(power);
    expect(found("battery")).toEqual(
      expect.arrayContaining([...power, "sec-power-models", "sec-localai-power"]),
    );
    expect(found("ollama", none)).toEqual(["sec-ai-computer"]);
    expect(found("local ai", none)).toContain("sec-ai-computer");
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
