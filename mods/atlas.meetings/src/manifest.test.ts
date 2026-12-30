// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Meetings mod is a switch and nothing else (#1271), as the Voice mod is: the manifest asks for
// nothing, and there is no code here that could be given anything.

import { describe, expect, it } from "vitest";
import recorderRs from "../../../src-tauri/src/speech/recorder.rs?raw";
import manifest from "../manifest.json";

const SOURCES = Object.keys(import.meta.glob("./**/*"));

describe("the Meetings mod", () => {
  it("asks for nothing, and only turns PM's recorder on and explains it", () => {
    expect(manifest.permissions).toEqual([]);
    expect(manifest).not.toHaveProperty("internetHosts");
    expect(manifest).not.toHaveProperty("data");
    expect(Object.keys(manifest.contributions).sort()).toEqual(["help", "voice.meetings"]);
    expect(manifest.contributions["voice.meetings"]).toEqual({});
    // The recorder came with 1.8; the help speaks of the computer's own sound, which that PM couldn't take.
    expect(manifest.apiVersion.min).toBe("1.9");
  });

  it("has a page that says one line, and no other code", () => {
    expect(SOURCES.sort()).toEqual(["./index.html", "./main.ts"]);
  });

  it("says when PM stops by itself, as PM does it", () => {
    const [record] = manifest.contributions.help;
    expect(record!.body).toContain("nobody speaks for 15 minutes, or after 8 hours");
    // It hears the computer too, and can't tell a video from a call.
    expect(record!.body).toContain("anything else with speech in it, counts as somebody speaking");
    expect(recorderRs).toContain("const QUIET: f64 = 15.0 * 60.0;");
    expect(recorderRs).toContain("const LONGEST: usize = 8 * 60 * 60 * SAMPLE_RATE;");
  });
});
