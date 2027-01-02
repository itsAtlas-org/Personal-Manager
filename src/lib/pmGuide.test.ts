// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_TABS } from "../components/settings/registry";
import { HELP } from "./help";
import { HELP_WORDS } from "./helpWords";
import { setMoreLanguages } from "./moreLanguages";
import { CORE_NAV } from "./nav";
import { placeOfHelp, pmGuide, readPlace, wayTo } from "./pmGuide";

const grouping = vi.hoisted(() => ({ by: "company" as "company" | "kind" }));
vi.mock("./connectorGrouping", () => ({ readConnectorGrouping: () => grouping.by }));
afterEach(() => {
  grouping.by = "company";
  setMoreLanguages(false);
});

describe("what the assistant is told about PM", () => {
  // The assistant can only send somebody to what it knows the way to. If this fails for an entry you
  // added, say where it is in PLACES (lib/pmGuide.ts).
  it("knows where every help entry's subject is, and every place is one PM has", () => {
    const lost = Object.keys(HELP).filter((id) => {
      const place = placeOfHelp(id);
      return place === null || (place !== "" && readPlace(place) === null);
    });
    expect(lost).toEqual([]);
  });

  it.each(["company", "kind"] as const)("has every tab and section, sorted by %s", (by) => {
    grouping.by = by;
    setMoreLanguages(true);
    const { parts } = pmGuide("power", true);
    const places = new Set(parts.map((p) => p.place));
    for (const tab of CORE_NAV) expect(places, tab.label).toContain(`tab/${tab.id}`);
    for (const page of SETTINGS_TABS) {
      for (const s of page.sections) {
        const place = `settings/${page.id}/${s.id}`;
        // Connectors sorted the other way has other sections: nobody is sent to one that isn't there.
        if (s.by && s.by !== by) {
          expect(places, s.label).not.toContain(place);
          continue;
        }
        expect(places, s.label).toContain(place);
        expect(wayTo(place)).toBe(`Settings → ${page.label} → ${s.label}`);
      }
    }
    for (const part of parts) expect(part.way === null, part.name).toBe(part.place === null);
  });

  it("sends nobody to a choice of languages that isn't there", () => {
    const places = pmGuide("power", true).parts.map((p) => p.place);
    expect(places).not.toContain("settings/general/sec-general-language");
    expect(places).toContain("settings/developer/sec-dev-languages");
  });

  it("says which tabs are out of sight, and leaves out what only a tester sees", () => {
    const small = pmGuide("min");
    expect(small.tabs).toContain("Focus");
    expect(small.hidden_tabs).toEqual(["Moods", "Teach"]);
    expect(small.parts.some((p) => p.place === "tab/dev")).toBe(false);
    expect(pmGuide("min", true).tabs).toContain("Dev");
  });

  // Asked "how do I stop showing which AI models I use", PM found nothing and took it for an idea.
  it("tells how to hide the models in the sidebar in the words somebody asks with", () => {
    const part = pmGuide("standard").parts.find((p) => p.name === "Models in the sidebar");
    expect(part?.way).toBe("Settings → Look → How much shows");
    for (const word of ["stop showing", "which AI models you are using", "sidebar", "Hiding"])
      expect(part?.text).toContain(word);
  });

  it("passes the words people ask with along, each for a help entry there is", () => {
    expect(Object.keys(HELP_WORDS).filter((id) => !(id in HELP))).toEqual([]);
    const voice = pmGuide("standard").parts.find((p) => p.text === HELP["settings-voice-by"].body);
    expect(voice?.words).toContain("dictate");
  });

  it("still finds the files to review from a link to the tab they had", () => {
    expect(readPlace("tab/review")).toEqual({ kind: "tab", view: "documents" });
    expect(wayTo("tab/review")).toBe("Documents tab");
  });

  it("reads no address that isn't a place", () => {
    for (const id of [
      "",
      "tab",
      "tab/nowhere",
      "tab/focus/x",
      "settings/none",
      "settings/ai/sec-none",
      "settings/ai/sec-ai-keys/x",
      "https://example.org",
    ])
      expect(readPlace(id), id).toBeNull();
  });

  it("still opens the right place from a link to what was the Local AI page", () => {
    const at = (id: string) => readPlace(id);
    const ai = (section: string) => ({ kind: "settings", tab: "ai", section });
    expect(at("settings/localai")).toEqual(ai("sec-ai-computer"));
    expect(at("settings/localai/sec-localai-endpoint")).toEqual(ai("sec-ai-computer"));
    expect(at("settings/localai/sec-localai-roles")).toEqual(ai("sec-ai-models"));
    expect(at("settings/localai/sec-localai-downloaded")).toEqual(ai("sec-ai-local-models"));
    expect(at("settings/localai/sec-localai-power")).toEqual(ai("sec-localai-power"));
    expect(at("settings/ai/sec-ai-direct")).toEqual(ai("sec-ai-keys"));
  });
});
