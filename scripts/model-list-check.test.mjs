// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The weekly look at the local models: what counts as news, and what happens to the one issue.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { EXIT_LICENCE as GENERATORS } from "./generate-local-catalog.mjs";
import {
  differences,
  EXIT_LICENCE,
  lookedTooLongAgo,
  newcomers,
  parseFound,
  report,
} from "./model-list-check.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("what changed in the list", () => {
  const entry = (over) => ({ repo: "maker/One-GGUF", context_length: 8192, quants: [1], ...over });

  it("says nothing when it came out the same", () => {
    expect(differences([entry()], [entry()])).toEqual([]);
  });

  it("names the model and the part, never a value from the web", () => {
    expect(differences([entry()], [entry({ quants: [2], context_length: 1 })])).toEqual([
      { repo: "maker/One-GGUF", what: ["context length", "file sizes or downloads"] },
    ]);
  });

  it("says when a model dropped out or came in", () => {
    const other = entry({ repo: "maker/Two-GGUF" });
    expect(differences([entry()], [other])).toEqual([
      { repo: "maker/One-GGUF", what: ["no longer qualifies"] },
      { repo: "maker/Two-GGUF", what: ["now qualifies"] },
    ]);
  });
});

describe("new models worth a look", () => {
  const ledger = { looked: { on: "2027-01-01" }, models: { "maker/Known-4B-GGUF": {} } };
  const model = (over) => ({
    id: "maker/Fresh-9B-GGUF",
    gguf: { total: 9e9, context_length: 262144 },
    createdAt: "2027-02-03T10:00:00.000Z",
    downloads: 400_000,
    pipeline_tag: "text-generation",
    cardData: { license: "apache-2.0" },
    ...over,
  });
  const names = (...models) => newcomers(models, ledger).map((m) => m.repo);

  it("takes a popular one made since the last look", () => {
    expect(newcomers([model()], ledger)).toEqual([
      {
        repo: "maker/Fresh-9B-GGUF",
        billions: 9,
        context: 262144,
        licence: "apache-2.0",
        downloads: 400_000,
        since: "2027-02-03",
      },
    ]);
  });

  it("leaves out what was there at the last look, what few use, and what no home computer runs", () => {
    expect(
      names(
        model({ createdAt: "2026-12-31T10:00:00.000Z" }),
        model({ downloads: 900 }),
        model({ gguf: { total: 700e9 } }),
      ),
    ).toEqual([]);
  });

  it("leaves out pictures, search models and copies with the safety taken out", () => {
    expect(
      names(
        model({ pipeline_tag: "text-to-image" }),
        model({ id: "maker/Fresh-Embedding-GGUF" }),
        model({ id: "maker/Fresh-9B-Abliterated-GGUF" }),
      ),
    ).toEqual([]);
  });

  it("names a model once, by its most downloaded copy, and never one PM has from somebody else", () => {
    expect(
      names(
        model(),
        model({ id: "other/Fresh-9B-GGUF", downloads: 900_000 }),
        model({ id: "other/Known-4B-GGUF" }),
      ),
    ).toEqual(["other/Fresh-9B-GGUF"]);
  });

  it("never repeats a licence that isn't a plain id", () => {
    const [m] = newcomers([model({ cardData: { license: "see @someone" } })], ledger);
    expect(m.licence).toBe("unknown");
  });
});

it("asks for a look when nobody has looked for 60 days", () => {
  const ledger = { looked: { on: "2027-01-01" } };
  expect(lookedTooLongAgo(ledger, new Date("2027-02-20T00:00:00Z"))).toBeNull();
  expect(lookedTooLongAgo(ledger, new Date("2027-03-10T00:00:00Z"))).toBe("2027-01-01");
});

it("knows the generator's exit code for a licence to read", () => {
  expect(EXIT_LICENCE).toBe(GENERATORS);
});

it("the ledger says when somebody last looked", () => {
  const ledger = JSON.parse(readFileSync(join(ROOT, "src-tauri/model_licences.json"), "utf8"));
  expect(ledger.looked.on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

const NOTHING = { changed: [], licences: [], newcomers: [], looked: null };
const FRESH = {
  repo: "maker/Fresh-9B-GGUF",
  billions: 9,
  context: 262144,
  licence: "apache-2.0",
  downloads: 400_000,
  since: "2027-02-03",
};

describe("what may be posted", () => {
  it("throws on a missing or odd result", () => {
    for (const bad of [
      "",
      "{}",
      JSON.stringify({ ...NOTHING, licences: ["@someone look"] }),
      JSON.stringify({ ...NOTHING, changed: [{ repo: "a/b", what: ["click here"] }] }),
      JSON.stringify({ ...NOTHING, newcomers: [{ ...FRESH, downloads: "many" }] }),
    ]) {
      expect(() => parseFound(bad)).toThrow(/missing or malformed/);
    }
  });
});

describe("the one issue", () => {
  const now = new Date("2027-02-09T06:00:00Z");
  const run = (found, open) => {
    const calls = [];
    const gh = (args, opts) => {
      calls.push([args.slice(0, 2).join(" "), opts?.input]);
      return args[0] === "api" ? JSON.stringify(open ? [open] : []) : "";
    };
    const env = { GITHUB_REPOSITORY: "o/r", FOUND: JSON.stringify(found) };
    return { did: report({ env, gh, now }), calls };
  };

  it("opens one, and the same news a week later is not news, whatever the downloads", () => {
    const first = run({ ...NOTHING, newcomers: [FRESH] });
    expect(first.did).toBe("issue opened");
    const body = first.calls.at(-1)[1];
    expect(body).toContain("[maker/Fresh-9B-GGUF](https://huggingface.co/maker/Fresh-9B-GGUF)");
    expect(body).toContain("about 400,000 downloads");
    const open = { number: 7, body };
    const again = run({ ...NOTHING, newcomers: [{ ...FRESH, downloads: 500_000 }] }, open);
    expect(again.did).toBe("issue already open, unchanged");
  });

  it("edits it when something else is found, and closes it when it is settled", () => {
    const open = { number: 7, body: "<!-- pm-model-list-check -->" };
    expect(run({ ...NOTHING, licences: ["maker/One-GGUF"] }, open).did).toBe("issue updated");
    const settled = run(NOTHING, open);
    expect(settled.did).toBe("clear (issue closed)");
    expect(settled.calls.map((c) => c[0])).toContain("issue close");
    expect(run(NOTHING).did).toBe("clear (no issue open)");
  });

  it("touches nothing when the look failed", () => {
    const gh = () => {
      throw new Error("must not be called");
    };
    expect(() => report({ env: { GITHUB_REPOSITORY: "o/r", FOUND: "" }, gh, now })).toThrow(
      /missing or malformed/,
    );
  });
});
