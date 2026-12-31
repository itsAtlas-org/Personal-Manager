// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What News says when it isn't allowed something sends the person to a place in PM, so every name in it
// has to be the one PM shows there.

import { expect, it } from "vitest";
// @ts-expect-error no @types/node (this repo has none: the root vite.config.ts says the same)
import { readFileSync } from "node:fs";
import { AI_OFF, INTERNET_OFF, LINKS_OFF, PERMISSION, isNotAllowed } from "./permissions";
import { PmError } from "./pm";

/** One of the files that draw PM's Mods tab. */
const modsTab = (file: string): string =>
  readFileSync(new URL(`../../../../src/components/mods/${file}`, import.meta.url), "utf8");

it("names each permission as PM's Mods tab does", () => {
  const words = modsTab("permissionWords.ts");
  for (const [id, text] of Object.entries(PERMISSION))
    expect(words).toContain(`  ${id}: say("${text}")`);
});

it("sends the person to the place in the Mods tab where it is allowed", () => {
  for (const text of [INTERNET_OFF, LINKS_OFF, AI_OFF]) {
    expect(text).toContain(
      "In PM's Mods tab, open the details of News and, under What it can do, ",
    );
  }
  const modRow = modsTab("ModRow.tsx");
  expect(modRow).toMatch(/\{say\("Details"\)\} <VisuallyHidden>\{say\("of \{name\}"/);
  expect(modRow).toMatch(
    /\{say\("What it can do"\)\}\{" "\}\s*<VisuallyHidden>\{say\("for \{name\}"/,
  );
  // "just below that"
  expect(modRow.indexOf("<ModAiLimit")).toBeGreaterThan(modRow.indexOf('say("What it can do")'));
  expect(AI_OFF).toContain("monthly AI limit");
  expect(modsTab("ModAiLimit.tsx")).toContain('label={say("Monthly AI limit');
});

it("goes by PM's code and not by its sentence", () => {
  expect(isNotAllowed(new PmError("Anything.", "MOD-2001"))).toBe(true);
  expect(isNotAllowed(new PmError("Anything.", "MOD-2002"))).toBe(true);
  expect(isNotAllowed(new PmError("That permission is off for this mod.", "MOD-6004"))).toBe(false);
  expect(isNotAllowed(new Error("MOD-2001"))).toBe(false);
});
