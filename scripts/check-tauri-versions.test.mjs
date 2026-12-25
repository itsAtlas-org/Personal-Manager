// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";

import { mismatched, pairs } from "./check-tauri-versions.mjs";

const npm = (versions) =>
  JSON.stringify({
    packages: Object.fromEntries(
      Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, { version }]),
    ),
  });
const cargo = (versions) =>
  Object.entries(versions)
    .map(([name, version]) => `[[package]]\nname = "${name}"\nversion = "${version}"\n`)
    .join("\n");

describe("tauri-versions", () => {
  it("finds the pair that stopped the installers in December 2026", () => {
    const all = pairs(
      npm({ "@tauri-apps/api": "2.13.0", "@tauri-apps/plugin-dialog": "2.9.0" }),
      cargo({ tauri: "2.12.7", "tauri-plugin-dialog": "2.8.4" }),
    );
    expect(mismatched(all).map((p) => p.crate)).toEqual(["tauri", "tauri-plugin-dialog"]);
  });

  it("leaves the patch version free", () => {
    const all = pairs(npm({ "@tauri-apps/api": "2.13.0" }), cargo({ tauri: "2.13.4" }));
    expect(all).toHaveLength(1);
    expect(mismatched(all)).toEqual([]);
  });

  it("passes over what has no counterpart: the command-line tool, a crate with no npm half", () => {
    const all = pairs(
      npm({ "@tauri-apps/api": "2.13.0", "@tauri-apps/cli": "2.99.0", react: "19.0.0" }),
      cargo({ tauri: "2.13.0", "tauri-build": "2.5.0", "tauri-plugin-single-instance": "2.4.0" }),
    );
    expect(all.map((p) => p.npm)).toEqual(["@tauri-apps/api"]);
  });
});
