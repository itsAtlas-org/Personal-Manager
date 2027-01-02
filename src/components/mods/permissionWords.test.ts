// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The plain words for each permission (permissionWords.ts) cover exactly the permissions the backend
// has: a new one without words would be shown to the user as a raw id, and a retired one's words would
// say something nothing can do. The list is read from the backend's table.

import { describe, expect, it } from "vitest";
import mapCallsRs from "../../../src-tauri/src/mods/api/map_calls.rs?raw";
import permissionsRs from "../../../src-tauri/src/mods/api/permissions.rs?raw";
import packageRs from "../../../src-tauri/src/mods/package.rs?raw";
import { LRI, RLO } from "./modFixtures";
import {
  classWords,
  PERMISSION_IDS,
  permissionNote,
  permissionWords,
  standingLine,
  wideningWords,
} from "./permissionWords";

/** The ids in `POLICIES`, in order, read from the source. */
function backendIds(): string[] {
  const table = permissionsRs.slice(
    permissionsRs.indexOf("pub const POLICIES"),
    permissionsRs.indexOf("pub fn policy("),
  );
  return [...table.matchAll(/row\(\s*"([a-z.]+)"/g)].map((m) => m[1]);
}

describe("permissionWords", () => {
  it("has words for every permission the backend has, and for no other", () => {
    expect(backendIds().length).toBeGreaterThan(10);
    expect([...PERMISSION_IDS].sort()).toEqual([...backendIds()].sort());
  });

  it("shows a permission PM has no words for as it is, never hidden", () => {
    expect(permissionWords("documents.text")).toBe(
      "Read the text of your documents and search them",
    );
    expect(permissionWords("future.thing")).toBe('Use "future.thing"');
    // A name that is a property of every object isn't mistaken for a known permission.
    expect(permissionWords("constructor")).toBe('Use "constructor"');
  });

  it("says what first party's own two let a mod do", () => {
    expect(permissionWords("map.tiles")).toBe(
      "Show map data that PM downloads or streams when you choose it",
    );
    expect(permissionWords("people.places")).toBe(
      "Read the names, addresses and current places of the people in your address book",
    );
  });

  it("says more under people.places, and only what the package check holds to", () => {
    // "Of its own": beside map.tiles, PM still fetches the squares the mod looks at.
    expect(permissionNote("people.places")).toBe(
      "It can't read phone numbers, emails or notes, and it has no internet access of its own: PM refuses that to any mod that asks for this.",
    );
    // The promise is package.rs's list: what may stand beside it, with nothing on it that sends.
    const beside = /pub const BESIDE_PEOPLE_PLACES: &\[&str\] = &\[([^\]]*)\]/.exec(packageRs);
    const may = [...(beside?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(may).toEqual([
      "storage",
      "ui.tab",
      "map.tiles",
      "map.layers",
      "places.read",
      "places.offer",
    ]);
    // Everything else is one line, an id that is a property of every object included.
    const noted = PERMISSION_IDS.filter((id) => permissionNote(id) !== null);
    expect(noted).toEqual([
      "map.tiles",
      "people.places",
      "calendar.pick",
      "calendar.sync",
      "voice.words",
      "map.share",
      "map.layers",
      "bookings.pick",
      "documents.pick",
      "people.relations",
      "pictures.save",
      "files.save",
      "health.read",
      "people.pick",
      "documents.words",
      "trips.share",
      "places.read",
      "places.offer",
    ]);
    expect(permissionNote("constructor")).toBeNull();
  });

  it("says more under people.relations, and only what the package check holds to", () => {
    expect(permissionNote("people.relations")).toBe(
      "It can't read phone numbers, emails, addresses or notes, and it has no internet access: PM refuses that to any mod that asks for this.",
    );
    const beside = /pub const BESIDE_PEOPLE_RELATIONS: &\[&str\] = &\[([^\]]*)\]/.exec(packageRs);
    const may = [...(beside?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(may).toEqual(["storage", "ui.tab"]);
  });

  it("says more under places.read, and only what the package check holds to", () => {
    expect(permissionNote("places.read")).toMatch(/no internet access of its own and no AI/);
    const beside = /pub const BESIDE_PLACES_READ: &\[&str\] = &\[([^\]]*)\]/.exec(packageRs);
    const may = [...(beside?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(may).toEqual([
      "storage",
      "ui.tab",
      "map.tiles",
      "map.layers",
      "people.places",
      "places.offer",
    ]);
  });

  it("says more under health.read, and only what the package check holds to", () => {
    expect(permissionNote("health.read")).toBe(
      "It has no internet access and no AI. All it can read beside this is when you were on a trip and in which town, if you allow it: PM refuses the rest to any mod that asks for this.",
    );
    const beside = /pub const BESIDE_HEALTH_READ: &\[&str\] = &\[([^\]]*)\]/.exec(packageRs);
    const may = [...(beside?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(may).toEqual(["storage", "ui.tab", "trips.read"]);
  });

  it("says more under people.pick, and only what the package check holds to", () => {
    expect(permissionNote("people.pick")).toBe(
      "PM shows you the list. The mod gets only the names and the things you tick there, never a phone number, an email or an address, and it has no internet access: PM refuses that to any mod that asks for this.",
    );
    // No internet, no links, and nothing that saves or sends; a model may stand beside it, as PM asks for that one.
    const beside = /pub const BESIDE_PEOPLE_PICK: &\[&str\] = &\[([^\]]*)\]/.exec(packageRs);
    const may = [...(beside?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(may).toEqual(["storage", "ui.tab", "calendar.read", "ai", "documents.words"]);
  });

  it("says under map.tiles what a mod is told of the person's areas, and what it never is", () => {
    expect(permissionNote("map.tiles")).toBe(
      "It also sees which areas of the map you downloaded and what they are called, but not where you keep them.",
    );
    // What `map.status` says of an area: its name, and no folder.
    const told = /fn area\(area: &AreaView\) -> Value \{([\s\S]*?)\n\}/.exec(mapCallsRs)?.[1] ?? "";
    const fields = [...told.matchAll(/"(\w+)":/g)].map((m) => m[1]);
    expect(fields).toEqual(["id", "name", "bounds", "maxZoom", "state", "bytes"]);
  });

  it("names each class, and says nothing for one it doesn't know", () => {
    expect(classWords("read")).toBe("Reads your data");
    expect(classWords("egress")).toBe("Reaches outside PM");
    expect(classWords("toString")).toBeNull();
    expect(classWords("unknown")).toBeNull();
  });
});

describe("standingLine", () => {
  it("says what a permission with no checkbox of its own comes to", () => {
    expect(standingLine({ when: "auto", offBecause: null })).toBe("Always on.");
    expect(standingLine({ when: "first-use", offBecause: null })).toBe(
      "PM asks you the first time the mod needs this.",
    );
    expect(standingLine({ when: "install-then-first-use", offBecause: null })).toBe(
      "PM asks you the first time the mod needs this.",
    );
    expect(standingLine({ when: "ask", offBecause: null })).toBe(
      "Off until you turn it on in the Mods tab.",
    );
    // Never this mod's: it must not send the person to the Mods tab for a switch that isn't there.
    expect(standingLine({ when: "never", offBecause: null })).toBe(
      "Only a mod Atlas made and signed can have this.",
    );
    // The backend's own reason wins where it gave one.
    expect(standingLine({ when: "ask", offBecause: "Nobody has checked this mod." })).toBe(
      "Nobody has checked this mod.",
    );
  });

  it("does not call a first-party mod's AI 'always on': the money question still comes", () => {
    expect(standingLine({ id: "ai", when: "auto", offBecause: null })).toContain("monthly limit");
    // Only `ai`: every other automatic permission is plainly on.
    expect(standingLine({ id: "storage", when: "auto", offBecause: null })).toBe("Always on.");
    expect(standingLine({ id: "ai", when: "first-use", offBecause: null })).toBe(
      "PM asks you the first time the mod needs this.",
    );
  });
});

describe("wideningWords", () => {
  it("says each kind of widening in words, in PM's wording for permissions", () => {
    expect(wideningWords("permission:ai")).toBe(
      "Ask an AI model to do things for it, which can cost money",
    );
    expect(wideningWords("host:api.example.com")).toBe("Reach api.example.com on the internet");
    expect(wideningWords("secret:API_KEY")).toBe("Keep a saved key called “API_KEY”");
    expect(wideningWords("contribution:calendar overlay")).toBe(
      "Add something of its own to PM: calendar overlay",
    );
    expect(wideningWords("contribution:focus.panel")).toBe("Have a panel of its own on Focus");
    expect(wideningWords("contribution:voice.input")).toBe(
      "Put a microphone on PM's text boxes, and let you talk with the assistant",
    );
    expect(wideningWords("contribution:voice.meetings")).toBe("Add a Meetings tab that records");
  });

  it("shows one it doesn't know as it is, never hidden", () => {
    expect(wideningWords("something:else")).toBe("something:else");
    expect(wideningWords("plain")).toBe("plain");
    expect(wideningWords("permission:future.thing")).toBe('Use "future.thing"');
  });

  it("takes direction-changing characters and line breaks out of what the mod named", () => {
    expect(wideningWords(`host:a${RLO}.example\ncom`)).toBe("Reach a .example com on the internet");
    expect(wideningWords(`secret:K${RLO}y`)).toBe("Keep a saved key called “K y”");
    expect(wideningWords(`contribution:x${LRI}y`)).toBe("Add something of its own to PM: x y");
    expect(wideningWords(`odd${RLO}:thing`)).toBe("odd :thing");
  });
});
