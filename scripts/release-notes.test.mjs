// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The release page (.github/RELEASE_NOTES.md) links straight to each installer, so an old version
// left in a link would hand people an old PM. The page may lag the tree between releases, so this
// compares it with its own first line; check-version-lockstep.mjs --tag compares that with the tag.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("../.github/RELEASE_NOTES.md", import.meta.url), "utf8");
const version = page.match(/\*\*v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\*\*/)?.[1];
const DOWNLOADS = "https://github.com/itsAtlas-org/Personal-Manager/releases/download/";

describe("the release page", () => {
  it("links to every installer of the version it names", () => {
    const links = [...page.matchAll(/\]\((https:[^)]*\/releases\/download\/[^)]*)\)/g)];
    expect(links.map((m) => m[1]).sort()).toEqual(
      [
        `PM-${version}-1.x86_64.rpm`,
        `PM_${version}_aarch64.dmg`,
        `PM_${version}_amd64.AppImage`,
        `PM_${version}_amd64.deb`,
        `PM_${version}_x64-setup.exe`,
      ].map((file) => `${DOWNLOADS}v${version}/${file}`),
    );
  });

  it("says alpha or beta, as its version does", () => {
    const stage = version.split("-")[1]?.split(".")[0];
    const said = page.match(/^PM is an? \*\*(alpha|beta)\*\*/m)?.[1];
    expect(said).toBe(stage);
  });

  it("links only to sections the README has", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const anchors = [...readme.matchAll(/^#+ (.+)$/gm)].map((m) =>
      m[1]
        .toLowerCase()
        .replace(/[^\w\- ]/g, "")
        .replaceAll(" ", "-"),
    );
    const linked = [...page.matchAll(/Personal-Manager#([\w-]+)\)/g)].map((m) => m[1]);
    expect(linked.length).toBeGreaterThan(0);
    for (const anchor of linked) expect(anchors).toContain(anchor);
  });
});
