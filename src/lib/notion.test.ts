// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { documentLinkName } from "./documentLinks";
import { broughtWords, missedWords, rootWords } from "./notion";
import type { NotionProgress, NotionRoot } from "./types";

const root = (over: Partial<NotionRoot>): NotionRoot => ({
  id: "a",
  title: "Trip",
  database: false,
  pages: 5,
  fresh: 0,
  changed: 0,
  deleted: 0,
  ...over,
});

describe("what PM says about pages out of Notion", () => {
  it("says how much of a page isn't in PM yet", () => {
    expect(rootWords(root({ fresh: 5 }))).toBe("5 pages");
    expect(rootWords(root({}))).toBe("5 pages, all in PM");
    expect(rootWords(root({ fresh: 1, changed: 2, deleted: 1 }))).toBe(
      "5 pages, 1 not in PM yet, 2 changed in Notion, 1 deleted in PM",
    );
    expect(rootWords(root({ database: true, pages: 1, fresh: 1 }))).toBe("Database");
  });

  it("counts what came, and says so when nothing did", () => {
    const none = { added: 0, updated: 0, same: 0 } as NotionProgress;
    expect(broughtWords(none)).toBe("Nothing new");
    expect(broughtWords({ ...none, added: 1, same: 3 })).toBe("1 new document, 3 unchanged");
  });

  it("names what stayed behind, a kind it doesn't know too", () => {
    expect(missedWords({ file: 2, unknown: 1, toString: 1, hologram: 1 })).toEqual([
      "2 files PM couldn’t fetch",
      "3 parts PM doesn’t know",
    ]);
  });
});

describe("a link to another document", () => {
  const name = "0f8fad5b-d9cb-469f-a165-70867728950e";
  it("is only its exact form", () => {
    expect(documentLinkName(`./doc-${name}.md`)).toBe(name);
    for (const no of [
      `doc-${name}.md`,
      `../doc-${name}.md`,
      `./doc-${name}.md#x`,
      `./doc-${name.toUpperCase()}.md`,
      "./doc-1.md",
      `https://example.com/./doc-${name}.md`,
    ])
      expect(documentLinkName(no)).toBeNull();
  });
});
