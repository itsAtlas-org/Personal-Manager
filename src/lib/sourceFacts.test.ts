// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the source knows, and — the part that was decided up front and matters most — what it says
// when the source knows nothing (#701).

import { describe, expect, it } from "vitest";
import {
  knownFacts,
  SOURCE_FACT_KEYS,
  sourceFactValue,
  sourceFacts,
  UNKNOWN,
  YOU,
} from "./sourceFacts";
import type { Document } from "./types";

function doc(over: Partial<Document> = {}): Document {
  return {
    id: 1,
    title: "A",
    source_path: null,
    ext: "md",
    byte_size: 100,
    chunk_count: 1,
    created_at: null,
    ingested_at: "2026-07-30T09:00:00Z",
    project: "Unsorted",
    linked_projects: [],
    tags: [],
    importance: null,
    reviewed: false,
    last_activity: null,
    source_type: "vault",
    source_state: "ok",
    external_ref: null,
    source_id: null,
    source_parent_folder_id: null,
    source_parent_folder_name: null,
    source_folder_path: null,
    source_author: null,
    source_last_modified_by: null,
    source_created_at: null,
    source_size_bytes: null,
    source_modified_at: null,
    pm_refreshed_at: null,
    ...over,
  };
}

describe("what PM knows itself", () => {
  const MADE = "2026-07-30T09:00:00Z";
  const EDITED = "2026-08-02T10:00:00Z";

  it("says who wrote a document in PM, and when", () => {
    expect(knownFacts(doc({ source_id: "doc:1" }))).toEqual({
      author: YOU,
      modifiedBy: YOU,
      created: MADE,
      updated: MADE,
      size: 100,
    });
    expect(knownFacts(doc({ source_id: "doc:1", pm_refreshed_at: EDITED })).updated).toBe(EDITED);
    expect(knownFacts(doc({ source_id: "note:4" })).author).toBe(YOU);
  });

  it("doesn't say that a saved link is the person's own", () => {
    const link = knownFacts(doc({ source_id: "doc:1", written_by: "other" }));
    expect(link).toMatchObject({ author: null, modifiedBy: null, created: MADE });
  });

  it("has the dates of a saved chat or a mod's document, and no author", () => {
    for (const source_id of ["note:chat-3", "mod:atlas.example:1"]) {
      expect(knownFacts(doc({ source_id }))).toMatchObject({
        author: null,
        modifiedBy: null,
        created: MADE,
      });
    }
  });

  it("knows the dates of a file in the cloud that became a document here, and keeps its author", () => {
    for (const source_id of ["gdrive:robin@example.org:F1", "onedrive:robin@example.org:F1"]) {
      const facts = knownFacts(
        doc({ source_id, source_author: "Robin", pm_refreshed_at: EDITED, byte_size: 40 }),
      );
      expect(facts).toMatchObject({
        author: "Robin",
        modifiedBy: null,
        created: MADE,
        updated: EDITED,
        size: 40,
      });
    }
  });

  it("says who changed an added file last once it was edited here, and not who wrote it", () => {
    const facts = knownFacts(
      doc({ source_author: "Jane Okafor", source_modified_at: MADE, pm_refreshed_at: EDITED }),
    );
    expect(facts).toMatchObject({ author: "Jane Okafor", modifiedBy: YOU, updated: EDITED });
  });

  it("never takes a connected file for the person's own", () => {
    const facts = knownFacts(doc({ source_type: "index_only", pm_refreshed_at: EDITED }));
    expect(facts).toMatchObject({ author: null, modifiedBy: null, updated: null });
  });
});

describe("sourceFacts", () => {
  it("renders what the provider said", () => {
    const facts = sourceFacts(
      doc({
        source_author: "Jane Okafor",
        source_last_modified_by: "Sam Reyes",
        source_created_at: "2025-11-04T09:00:00Z",
        source_modified_at: "2025-12-20T09:00:00Z",
        source_size_bytes: 2_411_724,
      }),
    );
    expect(facts.map((f) => [f.label, f.value])).toEqual([
      ["Author", "Jane Okafor"],
      ["Modified by", "Sam Reyes"],
      // DD-MM-YYYY, like every other date in the app.
      ["Created", "04-11-2025"],
      // "Updated", not "Modified": it sits next to "Modified by", and two headings a word apart
      // that mean different things is a pair the reader has to stop and disambiguate.
      ["Updated", "20-12-2025"],
      ["Size", "2 MB"],
    ]);
    expect(facts.every((f) => f.known)).toBe(true);
  });

  it('says "Unknown" — never blank, never "you" — when the provider said nothing', () => {
    // The decision this module exists to hold. A local file has no author PM could honestly report,
    // and naming the person looking at the screen would be worse than no answer.
    const facts = sourceFacts(doc());
    expect(facts.map((f) => f.value)).toEqual([UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN]);
    expect(facts.every((f) => !f.known)).toBe(true);
  });

  it("always returns every fact, so two compare cards stay level", () => {
    // The duplicates surface renders these side by side. A card that dropped its unknown rows would
    // put "Created" on one side level with "Size" on the other — which is exactly the confusion the
    // panel was asked to remove.
    const known = sourceFacts(doc({ source_author: "Jane Okafor" }));
    const unknown = sourceFacts(doc());
    expect(known).toHaveLength(SOURCE_FACT_KEYS.length);
    expect(unknown).toHaveLength(SOURCE_FACT_KEYS.length);
    expect(known.map((f) => f.key)).toEqual(unknown.map((f) => f.key));
  });

  it("treats a zero-byte file as a size, but a missing size as unknown", () => {
    // Distinct cases with distinct answers: an empty file really is 0 B, whereas a Google-native
    // Doc has no byte size at all. `??` on a number would have collapsed them.
    expect(sourceFactValue(doc({ source_size_bytes: 0 }), "size")).toBe("0 B");
    expect(sourceFactValue(doc({ source_size_bytes: null }), "size")).toBe(UNKNOWN);
  });
});
