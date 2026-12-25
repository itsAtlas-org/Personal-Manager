// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tauri's npm packages and Rust crates are on the same minor version.
//
// WHY. `tauri build` refuses to start when they differ ("Found version mismatched Tauri packages"), and
// nothing else does: the type-check and the tests pass, and `tauri dev` only logs it. Dependabot
// updates npm and cargo in separate pull requests, so each half arrives alone. It was the one real failure the installer
// dry runs found between 2 November and 25 December 2026 (20 runs, on ten commits), and those are
// slow and not required. This says it in a second, in a check that is.
//
// The rule is the command-line tool's own: major and minor equal, patch free, for each package that has
// a crate (`@tauri-apps/api` with `tauri`, `@tauri-apps/plugin-x` with `tauri-plugin-x`). It reads the
// two lockfiles, which is what gets built.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** `@tauri-apps/api` and the plugins PM uses, as `[{ npm, crate, npmVersion, crateVersion }]`. */
export function pairs(packageLock, cargoLock) {
  const crates = new Map(
    [
      ...cargoLock
        .replace(/\r\n/g, "\n")
        .matchAll(/^name = "(tauri(?:-plugin-[a-z0-9-]+)?)"\nversion = "([^"]+)"/gm),
    ].map((m) => [m[1], m[2]]),
  );
  const found = [];
  for (const [path, entry] of Object.entries(JSON.parse(packageLock).packages)) {
    const name = /^node_modules\/@tauri-apps\/(api|plugin-[a-z0-9-]+)$/.exec(path)?.[1];
    if (!name) continue;
    const crate = name === "api" ? "tauri" : `tauri-${name}`;
    if (!crates.has(crate)) continue;
    found.push({
      npm: `@tauri-apps/${name}`,
      crate,
      npmVersion: entry.version,
      crateVersion: crates.get(crate),
    });
  }
  return found;
}

const minor = (version) => version.split(".").slice(0, 2).join(".");

export const mismatched = (all) => all.filter((p) => minor(p.npmVersion) !== minor(p.crateVersion));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (path) => readFileSync(join(repoRoot, path), "utf8");
  const all = pairs(read("package-lock.json"), read("src-tauri/Cargo.lock"));
  if (!all.some((p) => p.crate === "tauri")) {
    console.error(
      "✗ tauri-versions: found no @tauri-apps/api and tauri to compare: the scan is broken",
    );
    process.exit(1);
  }
  const wrong = mismatched(all);
  if (wrong.length) {
    console.error("✗ tauri-versions: `tauri build` refuses these, the minor versions differ:\n");
    for (const p of wrong) {
      console.error(`  • ${p.npm} ${p.npmVersion} (npm) and ${p.crate} ${p.crateVersion} (cargo)`);
    }
    console.error("\n  Move the npm and the cargo half in the same pull request.");
    process.exit(1);
  }
  console.log(`✓ tauri-versions: ${all.length} npm packages match their crates' minor version`);
}
