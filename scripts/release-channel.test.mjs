// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A wrong answer here is silent: an alpha that isn't marked reaches everybody, and a beta that is
// reaches nobody.

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { alphaNote } from "../src/lib/alphaReleases";
import { channelOf } from "./release-channel.mjs";

describe("who is offered a release", () => {
  it("offers everybody the betas, and what comes after them", () => {
    for (const tag of ["v4.0.0-beta", "v4.0.1-beta", "v4.12.0-beta.2", "v5.0.0", "v4.1.0-rc.1"])
      expect(channelOf(tag), tag).toBe("everybody");
  });

  it("keeps the alphas after the first beta for who asks", () => {
    for (const tag of [
      "v4.0.1-alpha",
      "v4.1.0-alpha",
      "v4.1.0-alpha.3",
      "v5.0.0-alpha",
      "4.1.0-alpha",
    ])
      expect(channelOf(tag), tag).toBe("alpha");
  });

  it("offers everybody the alphas before the first beta", () => {
    for (const tag of ["v3.408.1-alpha", "v3.999.0-alpha", "v4.0.0-alpha"])
      expect(channelOf(tag), tag).toBe("everybody");
  });

  it("refuses what isn't a version", () => {
    expect(() => channelOf("latest")).toThrow();
  });

  it("draws the line where Settings says it is", () => {
    for (const version of ["3.999.0-alpha", "4.0.0-alpha"]) {
      expect(alphaNote(version, false), version).toBe("everybody");
      expect(channelOf(version), version).toBe("everybody");
    }
    for (const version of ["4.0.1-alpha", "4.1.0-alpha"]) {
      expect(alphaNote(version, false), version).toBe("waits");
      expect(channelOf(version), version).toBe("alpha");
    }
  });
});

describe("the publish job", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );

  it("marks an alpha as a pre-release, and nothing else", () => {
    const publish = workflow.slice(workflow.indexOf("- name: Publish release"));
    expect(publish).toContain('CHANNEL="$(node scripts/release-channel.mjs "$TAG")"');
    expect(publish).toMatch(/alpha\) MARK=\(--prerelease\) ;;\s+everybody\) MARK=\(\) ;;/);
    expect(publish.match(/--prerelease/g)).toHaveLength(1);
    expect(publish).toContain('"${MARK[@]}"');
  });
});
