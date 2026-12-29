// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The npm half of the third-party NOTICE, written to stdout for `just notice` to append.
//
// WHY. `cargo about` attributes the Rust crates and nothing else, so the shipped webview bundle —
// 122 production packages, including the @fontsource families PM then self-hosted — was conveyed with
// no attribution at all. MIT and ISC both require the copyright notice to travel with the software,
// and OFL-1.1 requires its own notice, so this was an unmet obligation on every release, not a
// tidiness matter.
//
// Each package's copyright line lives in its own LICENSE file, which is why this reads node_modules
// rather than working from the lockfile alone: a generic "MIT" block would satisfy nobody, because
// what MIT actually requires preserved is the copyright holder's name.
//
// It FAILS rather than emitting a short NOTICE when node_modules is missing or a licence file cannot
// be found. A NOTICE that silently omits packages is worse than none: it looks like compliance.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { productionPackages } from "./check-npm-licenses.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Filenames that hold a licence text, in the order worth trying. */
const LICENCE_FILES = [
  "LICENSE",
  "LICENSE.md",
  "LICENSE.txt",
  "LICENCE",
  "LICENCE.md",
  "LICENCE.txt",
  "LICENSE-MIT",
  "LICENSE-MIT.txt",
  "LICENSE-APACHE",
  "COPYING",
];

/** A package whose data is Apache-2.0 beside its own MIT code (libphonenumber-js) ships both texts;
 *  the Apache one is appended so the NOTICE carries it, as Apache-2.0 requires. */
function apacheTextAlongside(packageDir, chosen) {
  if (!existsSync(packageDir)) return "";
  let out = "";
  for (const entry of readdirSync(packageDir).sort()) {
    if (entry === chosen || !/^licen[cs]e[.-]apache/i.test(entry)) continue;
    try {
      out += "\n\n" + readFileSync(join(packageDir, entry), "utf8").replace(/\r\n/g, "\n").trim();
    } catch {
      // A directory with that name: nothing to add.
    }
  }
  return out;
}

/** A package's licence text, or null when it ships none. */
export function licenceTextFor(packageDir) {
  for (const name of LICENCE_FILES) {
    const path = join(packageDir, name);
    if (existsSync(path)) {
      const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n").trim();
      return text + apacheTextAlongside(packageDir, name);
    }
  }
  // Some packages put it in a subfolder, and @fontsource ships one LICENSE per family.
  if (existsSync(packageDir)) {
    for (const entry of readdirSync(packageDir)) {
      if (/^licen[cs]e/i.test(entry)) {
        const path = join(packageDir, entry);
        try {
          return readFileSync(path, "utf8").replace(/\r\n/g, "\n").trim();
        } catch {
          // A directory named "licenses" — keep looking rather than crashing.
        }
      }
    }
  }
  return null;
}

/** The NOTICE section, plus anything that could not be attributed. */
export function buildNotice(packages, readText) {
  const missing = [];
  const blocks = [];
  for (const pkg of [...packages].sort((a, b) => a.name.localeCompare(b.name))) {
    const text = readText(pkg.name);
    if (text === null) {
      missing.push(`${pkg.name}@${pkg.version} (${pkg.license ?? "no licence declared"})`);
      continue;
    }
    blocks.push(
      [
        "-".repeat(78),
        `${pkg.name} ${pkg.version}`,
        `SPDX-License-Identifier: ${pkg.license ?? "(none declared)"}`,
        "-".repeat(78),
        "",
        text,
        "",
      ].join("\n"),
    );
  }

  const header = [
    "",
    "=".repeat(78),
    "THIRD-PARTY SOFTWARE IN THE PM APPLICATION BUNDLE (npm)",
    "=".repeat(78),
    "",
    "The following packages are compiled into PM's user interface. Each is reproduced",
    "below with the licence and copyright notice its authors ship.",
    "",
    `${packages.length} packages.`,
    "",
  ].join("\n");

  return { text: header + blocks.join("\n"), missing };
}

/**
 * Notices for third-party DATA that is compiled into PM by hand, not through a package manager, so
 * neither half of the generated NOTICE would name it. Each entry is the author's licence text as
 * shipped. Add one here when a generated file in the tree carries someone else's work.
 */
export const HAND_ADDED = [
  {
    name: "OpenCage address-formatting (country address formats)",
    spdx: "MIT",
    source:
      "https://github.com/OpenCageData/address-formatting, commit 4388c4f2d9f2968fa7ea4ad34b9ee9dc20827524, " +
      "conf/countries/worldwide.yaml and conf/country_codes.yaml; reduced to the table in " +
      "src-tauri/src/people/address_format.rs",
    text: [
      "MIT License",
      "",
      "Copyright (c) 2020 Opencage GmbH - https://opencagedata.com",
      "",
      "Permission is hereby granted, free of charge, to any person obtaining a copy",
      'of this software and associated documentation files (the "Software"), to deal',
      "in the Software without restriction, including without limitation the rights",
      "to use, copy, modify, merge, publish, distribute, sublicense, and/or sell",
      "copies of the Software, and to permit persons to whom the Software is",
      "furnished to do so, subject to the following conditions:",
      "",
      "The above copyright notice and this permission notice shall be included in all",
      "copies or substantial portions of the Software.",
      "",
      'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
      "IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,",
      "FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE",
      "AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER",
      "LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,",
      "OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE",
      "SOFTWARE.",
    ].join("\n"),
  },
];

/** The hand-added section of the NOTICE. */
export function handAddedNotice(entries = HAND_ADDED) {
  const header = [
    "",
    "=".repeat(78),
    "THIRD-PARTY DATA COMPILED INTO PM BY HAND",
    "=".repeat(78),
    "",
  ].join("\n");
  const blocks = entries.map((e) =>
    [
      "-".repeat(78),
      e.name,
      `SPDX-License-Identifier: ${e.spdx}`,
      `Source: ${e.source}`,
      "-".repeat(78),
      "",
      e.text,
      "",
    ].join("\n"),
  );
  return header + blocks.join("\n");
}

function main() {
  const lock = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8"));
  const packages = productionPackages(lock);

  const modules = join(repoRoot, "node_modules");
  if (!existsSync(modules)) {
    console.error(
      "generate-npm-notice: node_modules is missing. Run `npm ci` first — the copyright lines this " +
        "NOTICE has to reproduce live in each package's own LICENSE file, not in the lockfile.",
    );
    process.exit(1);
  }

  const { text, missing } = buildNotice(packages, (name) => licenceTextFor(join(modules, name)));

  if (missing.length > 0) {
    console.error("generate-npm-notice: no licence text found for:\n");
    for (const m of missing) console.error(`  • ${m}`);
    console.error(
      "\nRefusing to write a NOTICE that omits them — a partial attribution file reads as compliance.",
    );
    process.exit(1);
  }

  process.stdout.write(text + "\n" + handAddedNotice());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
