// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The cover PM draws when it locks itself hides the page by a mark that three files have to spell alike
// (src/components/AppLockCover.tsx). One of them off, and the page shows behind the lock screen, or takes
// its keys.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("the app lock's cover", () => {
  it("hides the page that carries the mark, and whatever else hangs from the body", () => {
    const css = read("src/index.css");
    const rule = css.slice(css.indexOf("html[data-app-locked]"));
    const hidden = rule.slice(0, rule.indexOf("}"));
    expect(hidden).toContain("html[data-app-locked] [data-under-app-lock] *,");
    expect(hidden).toContain("html[data-app-locked] body > :not([data-app-lock]):not(#root),");
    expect(hidden).toContain("visibility: hidden !important");
    expect(read("src/lib/appLock.ts")).toContain('toggleAttribute("data-app-locked", locked)');
    expect(read("src/components/AppLockCover.tsx")).toMatch(/^ {6}data-app-lock$/m);
  });

  it("has the whole page under it, and is the first to hear a key", () => {
    const main = read("src/main.tsx");
    expect(main).toMatch(/<UnderVaultChangeCover[^>]*data-under-app-lock=""/);
    const calls = main.slice(main.indexOf("// First of all that listens"));
    expect(calls.indexOf("watchAppLock();")).toBeLessThan(calls.indexOf("watchVaultChange();"));
  });
});
