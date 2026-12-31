// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What `just words` rests on: finding a text, and knowing a translation that lost something.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  cataloguesFor,
  ofManifest,
  ofModelList,
  pathOf,
  saidInRust,
  wrongWith,
} from "./words/catalogues.mjs";
import { look, program, prose } from "./words/find.mjs";
import { sentencesIn } from "./words/rust.mjs";
import { corrections, csv, rows } from "./words/sheet.mjs";

// Inside the repo, so that the page's own types are found.
const folder = mkdtempSync("src/words-test-");
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let files = 0;
function read(source) {
  const file = join(folder, `one${files++}.tsx`).replaceAll("\\", "/");
  writeFileSync(file, source);
  return look(program([file]), file);
}

describe("finding PM's texts", () => {
  it("reads the keys of what is said, a counted one and one with a place of its own", () => {
    const { keys, left } = read(`
      import { say, sayAs, sayCount } from "../kit/lib/words";
      export const a = say("Copied {name}", { name: "x" });
      export const b = sayCount(2, "{n} file", "{n} files");
      export const c = sayAs("level", "Day");
    `);
    expect(keys.map((k) => k.key)).toEqual(["Copied {name}", "{n} file|{n} files", "level::Day"]);
    expect(left).toEqual([]);
  });

  it("finds a text nobody marked, and no class, address or fixed word", () => {
    const { left } = read(`
      export const Row = ({ kind }: { kind: "primary" | "quiet" }) => (
        <button className="px-2 text-ink" data-kind={kind} aria-label="Close the window">
          Nothing here yet
        </button>
      );
    `);
    expect(left.map((l) => l.text)).toEqual(["Close the window", "Nothing here yet"]);
  });

  it("finds a fixed word that fills a place and would stay English", () => {
    const { left } = read(`
      import { say } from "../kit/lib/words";
      export const f = (mode: "light" | "dark", name: string) =>
        say("{name} is {mode}", { name, mode });
    `);
    expect(left.map((l) => l.text)).toEqual(["{mode}: dark, light"]);
  });

  it("finds a name of the code that stands on the page", () => {
    const { left } = read(`
      export const One = ({ name }: { name: "All" | "Starred" }) => <p>{name}</p>;
    `);
    expect(left.map((l) => l.text)).toEqual(["{name}: All, Starred"]);
  });

  it("finds what a screen reader says of an element made by hand", () => {
    const { left } = read(`
      export const f = (el: Element) => {
        el.setAttribute("aria-label", "Projects");
        el.setAttribute("role", "group");
      };
    `);
    expect(left.map((l) => l.text)).toEqual(["Projects"]);
  });

  it("refuses a value where the text itself belongs", () => {
    const { problems } = read(`
      import { say } from "../kit/lib/words";
      export const f = (x: string) => say(x);
    `);
    expect(problems).toHaveLength(1);
  });

  it("marks them, a sentence with a value in it as one", () => {
    const { text } = read(`
      export const Row = ({ name }: { name: string }) => <p>Copied {name} to your notes.</p>;
    `);
    expect(text).toContain('say("Copied {name} to your notes.", { name })');
    expect(text).toMatch(/import \{ say \} from "\.\.\/kit\/lib\/words"/);
  });

  it("takes a sentence with a semicolon or a way through the menus for one", () => {
    expect(prose("It stays here; nothing is sent.")).toBeTruthy();
    expect(prose("Turn it on in Settings > Voice first.")).toBeTruthy();
    expect(prose("px-2 text-ink; color: red")).toBeFalsy();
  });
});

describe("a translation", () => {
  it("keeps every place and tag of the English text", () => {
    expect(wrongWith("Copied {name}", "{name} kopiert", "de")).toBeNull();
    expect(wrongWith("Copied {name}", "Kopiert", "de")).toBe("lost {name}");
    expect(wrongWith("Copied {name}", "{nome} kopiert", "de")).toContain("{nome}");
    expect(wrongWith("Read <b>this</b>", "Lies das", "de")).toContain("tags");
    expect(wrongWith("Copied", "", "de")).toBe("isn't translated");
  });

  it("has the forms its language counts in", () => {
    const key = "{n} file|{n} files";
    expect(wrongWith(key, "Eine Datei|{n} Dateien", "de")).toBeNull();
    expect(wrongWith(key, "{n} Dateien", "de")).toContain("2 forms");
    expect(wrongWith(key, "{n} 个文件", "zh-Hans")).toBeNull();
    expect(wrongWith(key, "{n} 个文件|{n} 个文件", "zh-Hans")).toContain("1 form");
  });

  it("is where the text is used: once in the kit for everybody, or in each mod", () => {
    expect(cataloguesFor(["src/App.tsx", "src/kit/ui/Modal.tsx"])).toEqual(["kit"]);
    expect(cataloguesFor(["src/App.tsx", "mods/atlas.news/src/App.tsx"])).toEqual([
      "app",
      "mods/atlas.news/src/locales",
    ]);
    expect(pathOf("app", "de")).toBe("src/locales/de/app.json");
    expect(pathOf("mods/atlas.news/src/locales", "hi")).toBe("mods/atlas.news/src/locales/hi.json");
  });
});

describe("what isn't in the page's code", () => {
  it("finds Rust's sentences, and what it says itself", () => {
    const rust = `
      fn f() -> Result<()> { bail!("PM couldn't read {name}."); }
      fn g() { log::warn!("the store is slow today"); app_language::say("Recording now") }
    `;
    expect(sentencesIn("some_file.rs", rust).texts).toEqual(["PM couldn't read {name}."]);
    expect(saidInRust(rust)).toEqual(["Recording now"]);
  });

  it("finds a mod's lines and a model's", () => {
    const help = [{ id: "a", title: "What it does", body: "It counts." }];
    expect(
      ofManifest({
        id: "atlas.x",
        name: "Counter",
        description: "Counts.",
        permissions: [{ id: "storage", why: "Keeps the count." }],
        contributions: { "nav.tab": { label: "Counter" }, help },
      }),
    ).toEqual(["Counter", "Counts.", "Keeps the count.", "Counter", "What it does", "It counts."]);
    expect(
      ofModelList({
        models: [{ id: "m", note: "Fast.", licence: { name: "MIT", summary: "Open." } }],
      }),
    ).toEqual(["Fast.", "Open."]);
  });

  it("writes a table a reader corrects, and reads it back as Excel saves it", () => {
    const texts = [
      { key: "Save", catalogue: "kit", at: "src/kit/ui/Dialog.tsx:1" },
      { key: "the star itself::Star", catalogue: "app", at: "src/lib/contactsWords.ts:9" },
      { key: 'Copied "{name}", twice', catalogue: "app", at: "src/components/mail/MailView.tsx:4" },
    ];
    const lines = rows(texts, (_, key) => `de ${key}`);
    expect(lines.map((l) => l.slice(0, 3))).toEqual([
      ["Mail", 'Copied "{name}", twice', ""],
      ["People", "Star", "the star itself"],
      ["Everywhere in PM", "Save", ""],
    ]);
    lines[1][4] = " Stern ";
    expect(corrections(csv(lines))).toEqual([{ key: "the star itself::Star", better: "Stern" }]);
    const excel = "\uFEFFNow;Better;Id\r\nSichern;Speichern;Save\r\n;;Open\r\n";
    expect(corrections(excel)).toEqual([{ key: "Save", better: "Speichern" }]);
    expect(() => corrections("Save,Speichern")).toThrow(/Better/);
  });
});
