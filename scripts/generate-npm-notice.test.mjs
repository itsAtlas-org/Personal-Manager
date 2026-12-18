// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hand-added half of the NOTICE: third-party data compiled in by hand (the country address
// formats) carries its author's licence text, and the generated file says where it came from.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { HAND_ADDED, handAddedNotice } from "./generate-npm-notice.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("the hand-added notices", () => {
  it("carry the MIT notice of the address formats, with the holder's name", () => {
    const text = handAddedNotice();
    expect(text).toContain("THIRD-PARTY DATA COMPILED INTO PM BY HAND");
    expect(text).toContain("SPDX-License-Identifier: MIT");
    expect(text).toContain("Copyright (c) 2020 Opencage GmbH");
    expect(text).toContain("Permission is hereby granted, free of charge");
    expect(text).toContain("THE SOFTWARE IS PROVIDED");
  });

  it("name the same commit as the table that was generated from it", () => {
    const table = readFileSync(join(repoRoot, "src-tauri/src/people/address_format.rs"), "utf8");
    const commit = /commit ([0-9a-f]{40})/.exec(HAND_ADDED[0].source)?.[1];
    expect(commit).toBeTruthy();
    expect(table).toContain(commit);
    expect(table).toContain("MIT licence");
  });

  it("give every entry what a notice needs", () => {
    for (const e of HAND_ADDED) {
      expect(e.name).not.toBe("");
      expect(e.spdx).not.toBe("");
      expect(e.source).toMatch(/^https:\/\//);
      expect(e.text.length).toBeGreaterThan(200);
    }
  });
});
