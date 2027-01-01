// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import rust from "../../../src-tauri/src/assistant/work_log.rs?raw";
import { WORK_LOG_APPS, WORK_LOG_HEADINGS, workLogPrompt } from "./workLogPrompt";

describe("the prompt for another AI app's log", () => {
  it("names the app, and holds the layout PM reads", () => {
    for (const { name } of WORK_LOG_APPS) {
      const lines = workLogPrompt(name).split("\n");
      expect(lines).toContain(`2. Write its first line: Work in ${name}`);
      for (const heading of WORK_LOG_HEADINGS) expect(lines).toContain(heading);
      expect(lines).toContain("2026-12-29 04:00 UTC");
    }
    expect(workLogPrompt("  ")).toContain("Work in this app");
  });

  it("uses only headings the reader in Rust knows", () => {
    for (const heading of WORK_LOG_HEADINGS) {
      const known = heading.startsWith("Finished in ") ? "finished in " : heading.toLowerCase();
      expect(rust).toContain(`"${known}"`);
    }
  });
});
