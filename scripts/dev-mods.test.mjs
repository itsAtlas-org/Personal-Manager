// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The list a dev build's Mods tab reads from `npm run dev:mods`. PM is the one that verifies it
// (index.rs, package.rs); these check what the script promises: the signatures hold under the key it
// hands to PM, the names and addresses are the ones PM asks for, and the data folder's own record of
// the public list comes back as it was.

import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import * as dev from "./dev-mods.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const [RECORD, BACKUP] = dev.RECORD_FILES;
const scratch = [];
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "pm-dev-mods-"));
  scratch.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** Minisign's own check, from the public line alone, as PM does it. Gives the trusted comment. */
function checked(publicLine, message, file) {
  const pub = Buffer.from(publicLine, "base64");
  expect(pub.length).toBe(42);
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: pub.subarray(10).toString("base64url") },
    format: "jwk",
  });
  const lines = file.toString("utf8").split("\n");
  const first = Buffer.from(lines[1], "base64");
  expect(first.subarray(0, 2).toString()).toBe("ED");
  expect(first.subarray(2, 10)).toEqual(pub.subarray(2, 10));
  const digest = createHash("blake2b512").update(message).digest();
  const comment = lines[2].slice("trusted comment: ".length);
  const both = Buffer.concat([first.subarray(10), Buffer.from(comment)]);
  expect(verify(null, digest, key, first.subarray(10))).toBe(true);
  expect(verify(null, both, key, Buffer.from(lines[3], "base64"))).toBe(true);
  return comment;
}

const mod = (id) => ({
  path: `${id}-v1.0.0/${id}-1.0.0.pmmod`,
  bytes: Buffer.from(id),
  entry: { id },
});

describe("the list", () => {
  it("is signed over its exact bytes, with its number and end in the signed comment", () => {
    const key = dev.makeKey();
    const files = dev.listing({
      mods: [mod("atlas.b"), mod("atlas.a")],
      seq: 12,
      key,
      now: new Date("2026-12-30T20:00:00.123Z"),
    });
    const index = files.get("index/index.json");
    expect(checked(key.publicLine, index, files.get("index/index.json.minisig"))).toBe(
      "pmindex:1\tseq:12\texpires:2027-01-29T20:00:00Z",
    );
    const read = JSON.parse(index);
    expect(read.issued).toBe("2026-12-30T20:00:00Z");
    expect(read.mods.map((m) => m.id)).toEqual(["atlas.a", "atlas.b"]);
    expect(files.get("atlas.a-v1.0.0/atlas.a-1.0.0.pmmod").toString()).toBe("atlas.a");
  });

  it("names packages where PM looks for them", () => {
    const rust = readFileSync(join(repoRoot, "src-tauri/src/mods/index.rs"), "utf8");
    expect(rust.replace(/\s+/g, "")).toContain(`"${dev.RELEASE_PREFIX}"`);
  });

  it("is served to this computer, and nothing else is", async () => {
    const { server, url } = await dev.serve(new Map([["index/index.json", Buffer.from("{}")]]));
    try {
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      expect(await (await fetch(`${url}index/index.json`)).text()).toBe("{}");
      expect((await fetch(`${url}package.json`)).status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe("the data folder's record", () => {
  it("gives a number above both the seen one and the build's lowest, and keeps the blacklist", () => {
    const dir = folder();
    expect(dev.minimumSeq()).toBeGreaterThan(0);
    expect(dev.afterRecord(dir, 9)).toEqual({ seq: 10, blacklist: [] });
    const blacklist = [{ id: "acme.x", versions: "*", action: "removed", reason: "no" }];
    const index = Buffer.from(JSON.stringify({ blacklist })).toString("base64");
    writeFileSync(join(dir, RECORD), JSON.stringify({ format: 1, seq: 14, index }));
    expect(dev.afterRecord(dir, 9)).toEqual({ seq: 15, blacklist });
    expect(dev.afterRecord(dir, 20).seq).toBe(21);
  });

  it("comes back byte for byte, and a file the run made goes", () => {
    const dir = folder();
    writeFileSync(join(dir, RECORD), "before");
    dev.keepRecord(dir);
    writeFileSync(join(dir, RECORD), "the dev list");
    writeFileSync(join(dir, BACKUP), "the dev list");
    expect(dev.putBackRecord(dir)).toBe(true);
    expect(readFileSync(join(dir, RECORD), "utf8")).toBe("before");
    expect(existsSync(join(dir, BACKUP))).toBe(false);
    expect(existsSync(join(dir, dev.ASIDE_FILE))).toBe(false);
    // Nothing kept aside: a second call leaves the record alone.
    expect(dev.putBackRecord(dir)).toBe(false);
    expect(readFileSync(join(dir, RECORD), "utf8")).toBe("before");
  });
});

it("runs only on a data folder that was named", () => {
  expect(() => dev.dataDirOf({})).toThrow(/PM_DATA_DIR/);
  expect(() => dev.dataDirOf({ PM_DATA_DIR: "copy" })).toThrow(/full path/);
  expect(dev.dataDirOf({ PM_DATA_DIR: repoRoot })).toBe(repoRoot);
});
