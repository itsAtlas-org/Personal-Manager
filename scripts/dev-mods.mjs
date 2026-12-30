// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Runs a dev build of PM whose Mods tab lists every mod in this checkout, so a mod that isn't
// published yet is installed with a click and stays installed, instead of being loaded from its
// folder again after each start.
//
//   PM_DATA_DIR=/path/to/a/copy npm run dev:mods
//
// It builds and packs each folder under mods/, signs the packages and a list of them with a key it
// makes for this one run, serves both to this computer only, and starts `tauri dev` pointed at them
// through the two settings a dev build already has (`PM_MODS_INDEX_URL`, `PM_MODS_TEST_KEY`;
// src-tauri/src/mods/fetch.rs and keys.rs). Nothing is published and nothing reaches PM-Mods. A
// release build has neither setting, and a dev build ignores both without `PM_DATA_DIR`.
//
// The key is never written down. PM checks a signature when it installs, not at each start, so what
// was installed here goes on working in later runs, with this command or with plain `tauri dev`.
//
// PM's record of the lists it has seen (`mods-index.json`, src-tauri/src/mods/index_state.rs) only
// takes a higher number each time, so a list from here would make that data folder refuse the public
// one afterwards. The record is therefore kept aside for the run and put back at the end; a run that was
// killed is made good by the next one. What the record says is withdrawn (its blacklist) is carried
// into the list served here.
//
// A mod is offered as an update only when its version went up, as in the public list. After a change
// without a new version, uninstall it and install it again (that deletes what the mod had stored).

import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { assemble, attach, buildArchive, CHECKSUMS, MANIFEST, verifyArchive } from "./pack-mod.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
/** index.rs `RELEASE_DOWNLOAD_PREFIX`: an entry names its public address, and PM swaps the start. */
export const RELEASE_PREFIX = "https://github.com/itsAtlas-org/PM-Mods/releases/download/";
export const RECORD_FILES = ["mods-index.json", "mods-index.json.bak"];
export const ASIDE_FILE = "mods-index.before-dev-list.json";
const VALID_DAYS = 30;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const timeText = (date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

// ---- Signing (minisign, prehashed: package.rs `check_minisign`) -----------------------------------

/** A key for this run. `publicLine` is what `PM_MODS_TEST_KEY` takes. */
export function makeKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const id = randomBytes(8);
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  return {
    id,
    privateKey,
    publicLine: Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64"),
  };
}

/** The four lines of a signature file over `message`; the trusted comment is signed too. */
export function signFile(key, message, trustedComment) {
  const digest = createHash("blake2b512").update(message).digest();
  const signature = sign(null, digest, key.privateKey);
  const both = Buffer.concat([signature, Buffer.from(trustedComment, "utf8")]);
  const first = Buffer.concat([Buffer.from("ED"), key.id, signature]).toString("base64");
  const second = sign(null, both, key.privateKey).toString("base64");
  return Buffer.from(
    `untrusted comment: a dev build's own list, not Atlas's\n${first}\n` +
      `trusted comment: ${trustedComment}\n${second}\n`,
  );
}

// ---- What is served -------------------------------------------------------------------------------

/** A built mod folder as a signed package and its entry in the list. */
export function signedMod(modDir, commit, key) {
  const unsigned = buildArchive(assemble({ modDir, commit }));
  const { entries, manifest: m } = verifyArchive(unsigned);
  const comment = [
    "pmmod:1",
    `id:${m.id}`,
    `version:${m.version}`,
    `tier:${m.tier}`,
    `author:${m.author}`,
    `sourceRepo:${m.sourceRepo}`,
    `commit:${m.commit}`,
    `api:${m.api}`,
  ].join("\t");
  const bytes = attach(unsigned, signFile(key, entries.get(CHECKSUMS), comment));
  const raw = JSON.parse(entries.get(MANIFEST).toString("utf8"));
  const path = `${m.id}-v${m.version}/${m.id}-${m.version}.pmmod`;
  return {
    path,
    bytes,
    entry: {
      id: m.id,
      name: raw.name,
      description: raw.description,
      tier: m.tier,
      author: m.author,
      version: m.version,
      api: m.api,
      url: `${RELEASE_PREFIX}${path}`,
      sha256: sha256(bytes),
      permissions: raw.permissions.map((p) => p.id).sort(),
      sourceRepo: m.sourceRepo,
      commit: m.commit,
      licence: raw.licence,
    },
  };
}

/** Every file PM may ask for, by its path under the address given to PM. */
export function listing({ mods, seq, blacklist = [], key, now = new Date() }) {
  const expires = timeText(new Date(now.getTime() + VALID_DAYS * 86_400_000));
  const index = Buffer.from(
    `${JSON.stringify(
      {
        format: 1,
        seq,
        issued: timeText(now),
        expires,
        revokedKeyIds: [],
        mods: mods.map((m) => m.entry).sort((a, b) => (a.id < b.id ? -1 : 1)),
        blacklist,
      },
      null,
      2,
    )}\n`,
  );
  const files = new Map(mods.map((m) => [m.path, m.bytes]));
  files.set("index/index.json", index);
  files.set(
    "index/index.json.minisig",
    signFile(key, index, `pmindex:1\tseq:${seq}\texpires:${expires}`),
  );
  return files;
}

/** index.rs `MIN_INDEX_SEQ`, read from the source so the two can't drift. */
export function minimumSeq(root = repoRoot) {
  const text = readFileSync(join(root, "src-tauri/src/mods/index.rs"), "utf8");
  const found = /^pub const MIN_INDEX_SEQ: u64 = (\d+);/m.exec(text);
  if (!found) throw new Error("MIN_INDEX_SEQ isn't in src-tauri/src/mods/index.rs any more");
  return Number(found[1]);
}

/** The number the list needs to be taken, and the blacklist in force, from the data folder's record. */
export function afterRecord(dataDir, minimum) {
  const path = join(dataDir, RECORD_FILES[0]);
  if (!existsSync(path)) return { seq: minimum + 1, blacklist: [] };
  const record = JSON.parse(readFileSync(path, "utf8"));
  const index = record.index ? JSON.parse(Buffer.from(record.index, "base64").toString()) : null;
  return { seq: Math.max(minimum, record.seq) + 1, blacklist: index?.blacklist ?? [] };
}

// ---- The data folder's own record -----------------------------------------------------------------

/** Put back the record a run kept aside. Nothing to do when none is. */
export function putBackRecord(dataDir) {
  const aside = join(dataDir, ASIDE_FILE);
  if (!existsSync(aside)) return false;
  const kept = JSON.parse(readFileSync(aside, "utf8"));
  for (const name of RECORD_FILES) {
    if (typeof kept[name] === "string")
      writeFileSync(join(dataDir, name), Buffer.from(kept[name], "base64"));
    else rmSync(join(dataDir, name), { force: true });
  }
  rmSync(aside);
  return true;
}

/** Keep the record aside, whole on disk before anything can change it. */
export function keepRecord(dataDir) {
  const kept = {};
  for (const name of RECORD_FILES) {
    const path = join(dataDir, name);
    kept[name] = existsSync(path) ? readFileSync(path).toString("base64") : null;
  }
  const aside = join(dataDir, ASIDE_FILE);
  writeFileSync(`${aside}.tmp`, JSON.stringify(kept));
  renameSync(`${aside}.tmp`, aside);
}

// ---- Running it -----------------------------------------------------------------------------------

/** Serve `files` on this computer only. */
export function serve(files) {
  const server = createServer((req, res) => {
    const body = req.method === "GET" ? files.get(req.url.slice(1)) : undefined;
    res.writeHead(body ? 200 : 404, { "Content-Length": body?.length ?? 0 });
    res.end(body);
  });
  return new Promise((done, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", () =>
      done({ server, url: `http://127.0.0.1:${server.address().port}/` }),
    );
  });
}

/** The data folder to use, or the sentence that says what is wrong with it. */
export function dataDirOf(env) {
  const dir = env.PM_DATA_DIR;
  if (!dir) {
    throw new Error(
      "set PM_DATA_DIR to a copy of PM's data folder first. A dev build takes a list of its own only there",
    );
  }
  if (!isAbsolute(dir)) throw new Error("PM_DATA_DIR must be a full path");
  return dir;
}

function buildMods(root) {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const dirs = readdirSync(join(root, "mods"))
    .map((name) => join("mods", name))
    .filter((dir) => existsSync(join(root, dir, MANIFEST)));
  for (const dir of dirs) {
    console.log(`dev-mods: building ${dir}`);
    execFileSync(
      process.execPath,
      ["node_modules/vite/bin/vite.js", "build", "--config", "mods/vite.config.ts"],
      {
        cwd: root,
        env: { ...process.env, PM_MOD_DIR: dir },
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
  }
  return { commit, dirs: dirs.map((dir) => join(root, dir)) };
}

async function main() {
  const dataDir = dataDirOf(process.env);
  mkdirSync(dataDir, { recursive: true });
  if (putBackRecord(dataDir))
    console.log("dev-mods: put back the record an earlier run left aside");

  const { commit, dirs } = buildMods(repoRoot);
  const key = makeKey();
  const mods = dirs.map((dir) => signedMod(dir, commit, key));
  const { seq, blacklist } = afterRecord(dataDir, minimumSeq());
  const { server, url } = await serve(listing({ mods, seq, blacklist, key }));
  for (const { entry } of mods) console.log(`dev-mods: ${entry.name} ${entry.version}`);
  console.log("dev-mods: starting PM. Its Mods tab lists these about 20 seconds after it opens.");

  keepRecord(dataDir);
  const code = await new Promise((done, failed) => {
    // Ctrl+C reaches `tauri dev` as well; this waits for it to end, then tidies up.
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {});
    const child = spawn(process.execPath, ["node_modules/@tauri-apps/cli/tauri.js", "dev"], {
      cwd: repoRoot,
      env: { ...process.env, PM_MODS_INDEX_URL: url, PM_MODS_TEST_KEY: key.publicLine },
      stdio: "inherit",
    });
    child.once("error", failed);
    child.once("exit", (status) => done(status ?? 1));
  }).finally(() => {
    server.close();
    putBackRecord(dataDir);
  });
  process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`✗ dev-mods: ${e.message}`);
    process.exit(1);
  });
}
