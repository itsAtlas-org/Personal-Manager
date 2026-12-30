// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Voice mod is a switch and nothing else (#1268): what PM does for it, it does itself. So the
// manifest asks for nothing, and there is no code here that could be given anything.

import { describe, expect, it } from "vitest";
import policyRs from "../../../src-tauri/src/mods/policy.rs?raw";
import { MOD, SHIFT } from "../../../src/lib/setupGuide";
import manifest from "../manifest.json";

const SOURCES = Object.keys(import.meta.glob("./**/*"));

describe("the Voice mod", () => {
  it("asks for nothing, and only turns PM's voice input on and explains it", () => {
    expect(manifest.permissions).toEqual([]);
    expect(manifest).not.toHaveProperty("internetHosts");
    expect(manifest).not.toHaveProperty("data");
    expect(Object.keys(manifest.contributions).sort()).toEqual(["help", "voice.input"]);
    expect(manifest.contributions["voice.input"]).toEqual({});
  });

  it("has a page that says one line, and no other code", () => {
    expect(SOURCES.sort()).toEqual(["./index.html", "./main.ts"]);
  });

  it("needs the PM that first knew the switch", () => {
    const [, major, minor] = /MOD_API_VERSION: \(u16, u16\) = \((\d+), (\d+)\)/.exec(policyRs)!;
    const [wantMajor, wantMinor] = manifest.apiVersion.min.split(".").map(Number);
    expect(wantMajor).toBe(Number(major));
    expect(wantMinor).toBeLessThanOrEqual(Number(minor));
    expect(wantMinor).toBeGreaterThanOrEqual(7);
  });

  it("names the shortcut PM listens for", () => {
    const speak = manifest.contributions.help[0]!.body;
    expect(speak).toContain("Ctrl+Shift+D");
    expect(["Ctrl+Shift+D", "⌘⇧D"]).toContain(`${MOD}${SHIFT}D`);
  });
});
