// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Everything" in setup is only true while each section of Settings has a screen, or a reason for none.

import { describe, expect, it } from "vitest";

import { MCP_SECTION_ID, SETTINGS_TABS, type SettingsTab } from "../settings/registry";
import {
  chaptersOf,
  goOnAt,
  NOT_ASKED,
  SCREENS,
  screenWith,
  stepFor,
  type Level,
} from "./setupScreens";

const all = { localAi: true, apps: true, voice: true };
const none = { localAi: false, apps: false, voice: false };
const steps = (level: Level, features = all, also: string[] = [], ai = true, battery = true) =>
  chaptersOf({
    level,
    features,
    projects: true,
    vault: true,
    ai,
    battery,
    lock: true,
    also,
  }).flatMap((c) => c.steps);

const shown = SCREENS.flatMap((s) =>
  s.parts.flatMap((p) => [...p.sections, ...(p.more ?? [])].map((id) => ({ tab: p.tab, id }))),
);

describe("the screens of setup", () => {
  it("have every section of Settings, once, or say why not", () => {
    const sections = SETTINGS_TABS.flatMap((t) => t.sections.map((s) => ({ tab: t.id, id: s.id })));
    const nowhere = sections.filter(
      ({ tab, id }) => !(id in NOT_ASKED) && !shown.some((s) => s.tab === tab && s.id === id),
    );
    expect(nowhere, "give it a screen in setupScreens.ts, or a line in NOT_ASKED").toEqual([]);
    const known = new Set<string>([...sections.map((s) => s.id), MCP_SECTION_ID]);
    expect(shown.filter((s) => !known.has(s.id))).toEqual([]);
    expect(Object.keys(NOT_ASKED).filter((id) => !known.has(id))).toEqual([]);
    expect(shown.filter((s) => s.id in NOT_ASKED)).toEqual([]);
    expect(new Set(shown.map((s) => s.id)).size).toBe(shown.length);
  });

  it("ask more with each level, and leave out what is switched off", () => {
    expect(steps("quick")).toEqual(["look", "add", "projects", "think", "vault", "done"]);
    const detailed = steps("detailed");
    const everything = steps("everything");
    expect(detailed.every((s) => everything.includes(s))).toBe(true);
    expect(everything.length).toBeGreaterThan(detailed.length);
    expect(everything).toEqual(expect.arrayContaining(["models", "battery", "apps", "voice"]));
    for (const off of ["apps", "voice"]) {
      expect(steps("everything", none)).not.toContain(off);
    }
  });

  it("ask about the AI only what there is to ask", () => {
    const ai = ["models", "battery", "helpers"];
    const asked = (...a: [boolean, boolean]) =>
      steps("everything", all, [], ...a).filter((s) => ai.includes(s));
    expect(asked(true, true)).toEqual(ai);
    expect(asked(true, false)).toEqual(["models", "helpers"]);
    expect(asked(false, false)).toEqual([]);
    expect(steps("quick").filter((s) => ai.includes(s))).toEqual([]);
  });

  it("write what the later ones need first", () => {
    const order = steps("everything");
    expect(order.indexOf("models")).toBeGreaterThan(order.indexOf("think"));
    expect(order.indexOf("files")).toBeGreaterThan(order.indexOf("vault"));
  });

  it("lead a link to the screen that has the page, and add it where the level doesn't", () => {
    expect(stepFor("accessibility", all)).toBe("reading");
    expect(stepFor("connectors", all)).toBe("add");
    expect(stepFor("ai", none)).toBe("think");
    expect(stepFor("voice", none)).toBeNull();
    expect(screenWith("sec-localai-power")?.id).toBe("battery");
    expect(screenWith("sec-ai-local-models")).toBeUndefined();
    expect(stepFor("storage" as SettingsTab, all)).toBeNull();
    expect(steps("quick", all, ["voice"])).toEqual([
      "look",
      "add",
      "projects",
      "think",
      "vault",
      "voice",
      "done",
    ]);
  });
});

describe("a first set-up that was left", () => {
  const at = (step: string, vault_written: boolean, aiChosen = true) =>
    goOnAt(
      {
        level: "everything",
        step,
        places: { cloud: false, local: false, later: true },
        placed: "",
        local_ai_here: false,
        folders: [],
        vault_written,
      },
      aiChosen,
    );

  it("goes on at its page", () => {
    expect(at("add", false, false)).toBe("add");
    expect(at("models", false)).toBe("models");
    expect(at("day", true)).toBe("day");
    expect(at("done", true)).toBe("done");
  });

  it("goes no further than an answer that wasn't kept", () => {
    expect(at("done", false)).toBe("vault");
    expect(at("day", false, false)).toBe("think");
    expect(at("day", true, false)).toBe("think");
  });

  it("finds a page also when it isn't there any more", () => {
    expect(at("projects", false, false)).toBe("think");
    expect(at("a page of another version", true)).toBe("look");
  });
});
