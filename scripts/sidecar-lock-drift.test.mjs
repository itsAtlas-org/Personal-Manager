// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The weekly Dependabot batch and the monthly document engine check: the settings they share, what
// counts as out of date, and what happens to the one issue.

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { parseEntries } from "./check-requirements-lock.mjs";
import { ageArgs, withHashesFrom } from "./regen-sidecar-locks.mjs";
import { driftLines, MIN_AGE_DAYS, parseChanges, report, standing } from "./sidecar-lock-drift.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

describe(".github/dependabot.yml", () => {
  it("opens every ecosystem on Monday and waits as long as the monthly check does", () => {
    const blocks = read(".github/dependabot.yml")
      .split(/^ {2}- package-ecosystem: /m)
      .slice(1);
    expect(blocks).toHaveLength(4);
    for (const block of blocks) {
      expect(block).toContain('interval: "weekly"\n      day: "monday"\n');
      expect(block).toContain(`cooldown:\n      default-days: ${MIN_AGE_DAYS}\n`);
    }
  });
});

describe("the 7-day wait when resolving", () => {
  it("adds nothing unless asked", () => {
    expect(ageArgs(undefined, ["pillow"])).toEqual([]);
    expect(ageArgs("", ["pillow"])).toEqual([]);
  });

  it("cuts off at the age, and lets the hand-written pins through", () => {
    expect(ageArgs("7", ["pillow"], new Date("2026-03-10T12:00:00Z"))).toEqual([
      "--exclude-newer",
      "2026-03-03T12:00:00.000Z",
      "--exclude-newer-package",
      "pillow=2026-03-10T12:00:00.000Z",
    ]);
  });

  it("refuses a value that would silently mean no wait", () => {
    for (const bad of ["a week", "0", "-7", "1.5"]) expect(() => ageArgs(bad, [])).toThrow(/days/);
  });
});

const lock = (...pins) =>
  pins.map((p) => `${p} \\\n    --hash=sha256:${"0".repeat(64)}`).join("\n");

describe("the hashes of an aged lock", () => {
  const [a, b, c] = ["a", "b", "c"].map((x) => x.repeat(64));
  const entry = (pin, ...hashes) =>
    `${pin} \\\n${hashes.map((h) => `    --hash=sha256:${h}`).join(" \\\n")}\n`;

  it("are the uncut pass's, under each fork's own marker and annotation", () => {
    const via = "    # via httpx\n";
    const cut =
      entry("Pi_Heif==1.0 ; x < '3'", a) + via + entry("pi-heif==2.0 ; x >= '3'", c) + via;
    const full = entry("pi-heif==1.0 ; x < '3'", a, b) + entry("pi-heif==2.0 ; x >= '3'", b, c);
    expect(withHashesFrom(cut, full)).toBe(
      entry("Pi_Heif==1.0 ; x < '3'", a, b) + via + entry("pi-heif==2.0 ; x >= '3'", b, c) + via,
    );
  });

  it("are never left short when the uncut pass lacks a pin", () => {
    expect(() => withHashesFrom(entry("anyio==1.0", a), "")).toThrow(/anyio==1\.0/);
  });
});

const moved = (before, after, state = "current") => driftLines(before, after, async () => state);

describe("what counts as out of date", () => {
  it("lists moved, new and dropped packages, once across both locks", async () => {
    const before = [lock("anyio==1.9.0", "gone==1.0"), lock("anyio==1.9.0")];
    const after = [lock("anyio==1.10.0", "new-one==2.0"), lock("anyio==1.10.0")];
    expect(await moved(before, after)).toEqual([
      "anyio: 1.9.0 -> 1.10.0",
      "gone: 1.0 -> none",
      "new-one: none -> 2.0",
    ]);
  });

  it("is quiet about a release newer than the wait that the lock already holds", async () => {
    const before = [lock("certifi==2026.10.2")];
    expect(await moved(before, [lock("certifi==2026.9.30")], "waiting")).toEqual([]);
  });

  it("says when a step back is from a withdrawn release, in a line the reporter takes", async () => {
    const before = [lock("certifi==2.0")];
    const after = [lock("certifi==1.9")];
    const lines = await moved(before, after, "withdrawn");
    expect(lines).toEqual(["certifi: 2.0 -> 1.9 (the locked release is withdrawn)"]);
    expect(parseChanges(JSON.stringify(lines))).toEqual(lines);
    expect(await moved(before, after)).toEqual(["certifi: 2.0 -> 1.9"]);
  });

  it("reads a release's standing from PyPI's record of it", () => {
    const now = new Date("2026-03-10T12:00:00Z");
    const release = (yanked, ...days) => ({
      info: { yanked },
      urls: days.map((d) => ({ upload_time_iso_8601: `2026-03-${d}T12:00:00.000000Z` })),
    });
    expect(standing(release(false, "08"), now)).toBe("waiting");
    // Its age is its first file's: wheels added later do not make a release new again.
    expect(standing(release(false, "09", "01"), now)).toBe("current");
    expect(standing(release(true, "08"), now)).toBe("withdrawn");
    expect(standing(release(false), now)).toBe("withdrawn");
    expect(standing(null, now)).toBe("withdrawn");
  });

  it("sees one fork of a package move while the other stays", async () => {
    const before = [lock("numpy==2.4.6 ; a", "numpy==2.5.1 ; b")];
    const after = [lock("numpy==2.4.7 ; a", "numpy==2.5.1 ; b")];
    expect(await moved(before, after)).toEqual(["numpy: 2.4.6 -> 2.4.7"]);
  });
});

/** `gh`, faked: records every call and answers the issue list with `issues`. */
function fakeGh(issues = []) {
  const calls = [];
  const gh = (args, options) => {
    calls.push({ args, input: options?.input });
    return args[0] === "api" ? JSON.stringify(issues) : "";
  };
  const verbs = () => calls.slice(1).map((c) => c.args.slice(0, 2).join(" "));
  return { gh, calls, verbs };
}

const run = (changes, gh) =>
  report({
    env: { GITHUB_REPOSITORY: "example/repo", CHANGES: JSON.stringify(changes) },
    gh,
    now: new Date("2026-03-01T06:43:00Z"),
  });

/** The issue as the reporter itself would have filed it for `changes`. */
function filed(changes) {
  const { gh, calls } = fakeGh();
  run(changes, gh);
  return { number: 5, body: calls.at(-1).input };
}

describe("the one issue", () => {
  it("is opened with the list and how to take it in", () => {
    const { gh, calls, verbs } = fakeGh();
    expect(run(["anyio: 1.9.0 -> 1.10.0"], gh)).toBe("issue opened");
    expect(verbs()).toEqual(["label create", "issue create"]);
    expect(calls.at(-1).input).toContain("- anyio: 1.9.0 -> 1.10.0");
    expect(calls.at(-1).input).toContain("PM_LOCK_MIN_AGE_DAYS=7 just lock-regen");
  });

  it("is left alone while the list is the same, and edited when it changes", () => {
    const open = filed(["anyio: 1.9.0 -> 1.10.0"]);
    const same = fakeGh([open]);
    run(["anyio: 1.9.0 -> 1.10.0"], same.gh);
    expect(same.verbs()).toEqual([]);
    const moved = fakeGh([open]);
    run(["anyio: 1.9.0 -> 1.11.0"], moved.gh);
    expect(moved.verbs()).toEqual(["issue edit", "issue comment"]);
  });

  it("is closed when nothing is out of date", () => {
    const { gh, verbs } = fakeGh([filed(["anyio: 1.9.0 -> 1.10.0"])]);
    expect(run([], gh)).toBe("clear (issue closed)");
    expect(verbs()).toEqual(["issue comment", "issue close"]);
  });

  it("fails, touching nothing, on a missing or odd list", () => {
    for (const bad of [undefined, "", "{}", '["@someone"]', '["a: 1 -> 2\\n@someone"]']) {
      expect(() => parseChanges(bad)).toThrow();
    }
    const { gh, calls } = fakeGh();
    expect(() => report({ env: { GITHUB_REPOSITORY: "example/repo" }, gh })).toThrow();
    expect(calls).toEqual([]);
  });
});

// The whole resolving job, in a copy of the tree, with a `uv` that answers from the committed locks
// and moves one package. As the real one does under `--exclude-newer`, it leaves hashes out of a cut
// resolution. A shebang script, so not on Windows (this runs on Linux in CI).
describe.skipIf(process.platform === "win32")("resolving", () => {
  const hashesUnder = (dir) =>
    ["requirements", "requirements-ocr", "requirements-voice"].flatMap((name) =>
      parseEntries(readFileSync(join(dir, "sidecar", `${name}.lock`), "utf8")).map((e) => e.hashes),
    );

  /** Returns GITHUB_OUTPUT, the arguments `uv` was given and the hashes of the locks written. */
  function resolveWith(edit) {
    const dir = mkdtempSync(join(tmpdir(), "pm-drift-"));
    try {
      for (const rel of ["scripts", "sidecar", "src-tauri/src/sidecar.rs"]) {
        cpSync(join(ROOT, rel), join(dir, rel), { recursive: true });
      }
      const uv = join(dir, "uv");
      writeFileSync(
        uv,
        `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync("uv-args.txt", args.join(" ") + "\\n");
const body = (name) => {
  const path = ${JSON.stringify(ROOT)} + "/sidecar/" + name + ".lock";
  const text = fs.readFileSync(path, "utf8").replace(/\\r\\n/g, "\\n");
  return text.slice(text.search(/^[a-z]/m));
};
// The cut call for the photo text recognition has --no-deps too: its packages are all there is.
const uncut = args.includes("--no-deps") && !args.includes("--exclude-newer");
let out = uncut
  ? body("requirements") + body("requirements-ocr") + body("requirements-voice")
  : args.includes("sidecar/requirements-voice.txt")
    ? body("requirements-voice")
    : body(args.includes("-") ? "requirements-ocr" : "requirements");
if (args.includes("--exclude-newer")) {
  out = out.replace(/( +--hash=\\S+)(?: \\\\\\n +--hash=\\S+)+/g, "$1");
}
process.stdout.write((${edit})(out));
`,
      );
      chmodSync(uv, 0o755);
      const out = join(dir, "out.txt");
      execFileSync(process.execPath, ["scripts/sidecar-lock-drift.mjs"], {
        cwd: dir,
        stdio: "pipe",
        env: {
          ...process.env,
          PATH: `${dir}${delimiter}${process.env.PATH}`,
          GITHUB_OUTPUT: out,
        },
      });
      return {
        out: readFileSync(out, "utf8"),
        uvArgs: readFileSync(join(dir, "uv-args.txt"), "utf8"),
        hashes: hashesUnder(dir),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("asks uv for week-old releases, exact pins excepted, and outputs what moved", () => {
    const { out, uvArgs, hashes } = resolveWith(
      `(t) => t.replace(/^certifi==[^ ]+/gm, "certifi==9999.1.1")`,
    );
    expect(out).toMatch(/^changes=\["certifi: [0-9.]+ -> 9999\.1\.1"\]\n$/);
    // Each lock takes two calls: the cut one picks versions, the uncut one gives every hash.
    const calls = uvArgs.trim().split("\n");
    expect(calls).toHaveLength(6);
    for (const call of [calls[0], calls[2], calls[4]]) {
      expect(call).toContain("--exclude-newer ");
      expect(call).toContain("--exclude-newer-package pillow=");
      expect(call).toContain("--exclude-newer-package rapidocr=");
      expect(call).toContain("--exclude-newer-package sherpa-onnx=");
    }
    for (const call of [calls[1], calls[3], calls[5]])
      expect(call).not.toContain("--exclude-newer");
    expect(hashes).toEqual(hashesUnder(ROOT));
  });

  it("fails when the resolution comes out unsound, rather than reporting it clear", () => {
    expect(() => resolveWith(`() => ""`)).toThrow(/not sound/);
  });
});

describe("sidecar-lock-refresh.yml", () => {
  const text = read(".github/workflows/sidecar-lock-refresh.yml").replace(/^\s*#.*$/gm, "");
  const [head, body] = text.split("\njobs:\n");
  const [resolveJob, reportJob] = body.split(/^ {2}report:$/m);

  it("runs monthly or by hand, holds no secret, and only the reporter can write", () => {
    expect(head).toMatch(/cron: "\d+ \d+ 1 \* \*"/);
    expect(head).toContain("workflow_dispatch:");
    expect(text).not.toMatch(/pull_request|\bpush:|secrets\.|id-token|environment:/);
    expect(resolveJob).not.toContain("write");
    expect(reportJob).toContain("issues: write");
    expect(text.match(/persist-credentials: false/g)).toHaveLength(2);
  });

  it("reports only after a resolve that succeeded", () => {
    expect(reportJob).toContain("needs: [resolve]");
    expect(reportJob).not.toMatch(/^ {4}if:/m);
  });
});
