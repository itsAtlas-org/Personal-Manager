// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { changedBeyondVersion, LANES, parseChanges, reasons } from "./ci-changed.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const real = (path) => readFileSync(join(repoRoot, path), "utf8");

const VERSION_FILES = [
  "package.json",
  "package-lock.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
];
const version = JSON.parse(real("package.json")).version;
const suffix = version.replace(/^\d+\.\d+\.\d+/, "");
/** PM's version in one of the real files, bumped the way a pull request does it. */
const bumped = (path, to = `999.1.2${suffix}`) => {
  const text = real(path);
  const own = path.includes("Cargo")
    ? text.replace(`name = "pm"\nversion = "${version}"`, `name = "pm"\nversion = "${to}"`)
    : text.replaceAll(`"version": "${version}"`, `"version": "${to}"`);
  expect(own, `${path} carries PM's version`).not.toBe(text);
  return own;
};
const modified = (...paths) => paths.map((path) => ({ status: "M", path }));

describe("changedBeyondVersion, on the real files", () => {
  for (const path of VERSION_FILES) {
    it(`${path}: a new version number alone is no change`, () => {
      expect(changedBeyondVersion(path, real(path), bumped(path))).toBe(false);
    });
    it(`${path}: a new label is one, since the rpm is named by it`, () => {
      expect(changedBeyondVersion(path, real(path), bumped(path, "999.1.2-other"))).toBe(true);
    });
  }

  it("sees a dependency that moved beside the version", () => {
    const lock = bumped("src-tauri/Cargo.lock");
    const moved = lock.replace(/(name = "tauri"\nversion = ")[^"]+/, "$1999.0.0");
    expect(moved).not.toBe(lock);
    expect(changedBeyondVersion("src-tauri/Cargo.lock", real("src-tauri/Cargo.lock"), moved)).toBe(
      true,
    );
    const npm = JSON.parse(bumped("package-lock.json"));
    npm.packages["node_modules/@tauri-apps/api"].version = "999.0.0";
    expect(
      changedBeyondVersion("package-lock.json", real("package-lock.json"), JSON.stringify(npm)),
    ).toBe(true);
  });

  it("counts a file it cannot read as changed", () => {
    expect(changedBeyondVersion("package.json", "{", "{")).toBe(true);
  });
});

describe("reasons", () => {
  const onlyBumped = ({ path }) => [real(path), bumped(path)];

  it("runs nothing for a screen change and its version bump", () => {
    const changes = modified("src/App.tsx", "src/lib/changelog.ts", ...VERSION_FILES);
    for (const lane of Object.keys(LANES)) expect(reasons(lane, changes, onlyBumped)).toEqual([]);
  });

  it("runs the system jobs, and no installer, for a change to the vault", () => {
    const changes = modified("src-tauri/src/vault/mod.rs", ...VERSION_FILES);
    expect(reasons("rust-os", changes, onlyBumped)).toEqual(["src-tauri/src/vault/mod.rs"]);
    expect(reasons("linux-bundle", changes, onlyBumped)).toEqual([]);
    expect(reasons("macos-bundle", changes, onlyBumped)).toEqual([]);
  });

  it("leaves other Rust code to main, unless a line of it is for Windows or macOS alone", () => {
    const path = "src-tauri/src/tasks.rs";
    const run = (status, before, after) =>
      reasons("rust-os", [{ status, path }], () => [before, after]).length > 0;
    expect(run("M", "fn a() {}\n", "fn b() {}\n")).toBe(false);
    expect(run("M", "fn a() {}\n", "#[cfg(windows)]\nfn a() {}\n")).toBe(true);
    expect(run("M", '#[cfg(target_os = "macos")]\n', '#[cfg(target_os = "linux")]\n')).toBe(true);
    expect(run("M", "if cfg!(windows) { 1 }\n", "if cfg!(windows) { 1 }\nfn b() {}\n")).toBe(false);
    expect(run("A", "", "#[cfg(not(windows))]\nfn a() {}\n")).toBe(true);
    expect(run("D", '#![cfg(all(unix, target_os = "macos"))]\n', "")).toBe(true);
    // Words about windows, the kind on a screen, are not.
    expect(run("M", "", "// opens two windows\nlet windows = 2;\n")).toBe(false);
  });

  it("builds both installers when a dependency moved", () => {
    const changes = modified("package-lock.json");
    const sides = () => [real("package-lock.json"), "{}"];
    for (const lane of ["linux-bundle", "macos-bundle"]) {
      expect(reasons(lane, changes, sides)).toEqual(["package-lock.json"]);
    }
  });

  it("builds when a file the installer carries is gone, not when it says something else", () => {
    const file = "sidecar/pm_sidecar.py";
    expect(reasons("linux-bundle", modified(file), onlyBumped)).toEqual([]);
    expect(reasons("linux-bundle", [{ status: "D", path: file }], onlyBumped)).toEqual([file]);
  });

  it("builds for what only one system's installer has", () => {
    const changes = modified("scripts/bundle-rpm.mjs", "src-tauri/Entitlements.plist");
    expect(reasons("linux-bundle", changes, onlyBumped)).toEqual(["scripts/bundle-rpm.mjs"]);
    expect(reasons("macos-bundle", changes, onlyBumped)).toEqual(["src-tauri/Entitlements.plist"]);
  });

  it("runs everything for the pull request that prepares a release", () => {
    const notes = ".github/RELEASE_NOTES.md";
    const changes = modified(notes, "src/lib/changelog.ts", ...VERSION_FILES);
    for (const lane of Object.keys(LANES)) {
      expect(reasons(lane, changes, onlyBumped)).toEqual([notes]);
    }
    // The Windows installer has no lane here, but a `paths:` filter, which has to name it too.
    expect(real(".github/workflows/windows-bundle-dryrun.yml")).toContain(`- "${notes}"`);
  });

  it("refuses a lane it does not know", () => {
    expect(() => reasons("windows-bundel", [], onlyBumped)).toThrow("no such lane");
  });
});

describe("the lists", () => {
  // Tauri and Rust read these by themselves as soon as they exist. PM has none of them yet.
  const NOT_THERE_YET = new Set([
    "src-tauri/tauri.macos.conf.json",
    "src-tauri/Info.plist",
    "rust-toolchain.toml",
  ]);

  it("name files that exist, so a renamed one cannot drop out unseen", () => {
    for (const path of new Set(Object.values(LANES).flat())) {
      if (NOT_THERE_YET.has(path)) continue;
      expect(existsSync(join(repoRoot, path)), path).toBe(true);
    }
  });

  it("cover everything the installers' configuration points at", () => {
    const bundle = JSON.parse(real("src-tauri/tauri.conf.json")).bundle;
    const named = [...bundle.icon, bundle.macOS.entitlements].map((path) => `src-tauri/${path}`);
    const lane = LANES["macos-bundle"];
    for (const path of named) {
      expect(
        lane.some((e) => (e.endsWith("/") ? path.startsWith(e) : e === path)),
        path,
      ).toBe(true);
    }
    for (const path of Object.keys(bundle.resources)) {
      expect(
        reasons("linux-bundle", [{ status: "D", path: path.slice(3) }], () => []),
      ).toHaveLength(1);
    }
  });
});

describe("parseChanges", () => {
  it("reads git's list, spaces and all", () => {
    expect(parseChanges("M\0a b.ts\0D\0c.rs\0")).toEqual([
      { status: "M", path: "a b.ts" },
      { status: "D", path: "c.rs" },
    ]);
    expect(parseChanges("")).toEqual([]);
  });
});
