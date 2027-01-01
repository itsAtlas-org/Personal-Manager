// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the SOURCE knows about a document — author, who last changed it, when it was created there,
// how big it is (#701).
//
// One module because three surfaces render the same four facts and must agree on every word of
// them: the duplicate compare cards (which is what prompted the ask — two copies of one file have to
// be tellable apart before anyone is asked to delete one), the Documents table, and the reader.
//
// **`null` means nobody said, and that renders as "Unknown".** Never blank, and never a guess that a file
// from somewhere else is the reader's own: a filesystem genuinely has no author to report. "You" is only
// said of what was written in PM (`knownFacts`). That decision is the reason this is a shared function
// rather than three `?? "—"` fallbacks that would drift apart.

import { formatBytes, formatDateOnly } from "./format";
import type { Document } from "./types";
import { say } from "../kit/lib/words";

/** What a provider that will not say is rendered as, everywhere. */
export const UNKNOWN = say("Unknown");

/** Which source facts exist, in the order they read. Doubles as the column key in the Documents
 *  table, so a stored column choice and a rendered row can't drift apart. */
export const SOURCE_FACT_KEYS = ["author", "modifiedBy", "created", "updated", "size"] as const;
export type SourceFactKey = (typeof SOURCE_FACT_KEYS)[number];

/** The heading each fact is shown under — one wording for all three surfaces.
 *
 *  "Updated" rather than "Modified", deliberately: it sits next to "Modified by", and two headings
 *  a word apart that mean different things (WHEN the source last changed vs WHO last changed it)
 *  is exactly the kind of pair a reader has to stop and disambiguate. */
export const SOURCE_FACT_LABELS: Record<SourceFactKey, string> = {
  author: say("Author"),
  modifiedBy: say("Modified by"),
  created: say("Created"),
  updated: say("Updated"),
  size: say("Size"),
};

/** Where the two dates come from, for the one who wonders why "Created" is the later of the two. They
 *  don't come from the same place: a document that states its own creation date is believed first, and
 *  a file copied onto this disk was "created" there the day it was copied, but changed long before. */
export const SOURCE_FACT_NOTES: Partial<Record<SourceFactKey, string>> = {
  created: say(
    "For a file on this computer, the date written inside it or, if there is none, when this copy was put on the disk. For a connected account, the date the account gives.",
  ),
  updated: say("When the file last changed, by the disk or the connected account it lives in."),
};

/** One fact, already rendered. `known` is false when the value is the {@link UNKNOWN} placeholder,
 *  so a surface can dim it without re-deriving which fields were null. */
export interface SourceFact {
  key: SourceFactKey;
  label: string;
  /** Where the value comes from, when its label alone could mislead. Shown on hover. */
  note?: string;
  value: string;
  known: boolean;
}

/** The same facts before they are words: `null` is what nobody knows. What the table sorts by. */
export interface KnownFacts {
  author: string | null;
  modifiedBy: string | null;
  created: string | null;
  updated: string | null;
  size: number | null;
}

/** Who a document written in PM is by. PM has no name for the person using it. */
export const YOU = say("You");

/** What is known about `doc`. A source's own word comes first. Where there is no source because the
 *  document was made in PM, PM was there and knows: a document written in the editor (`doc:`) and a
 *  Pinboard note (`note:`) are the person's own, and anything a chat or a mod saved has its dates, though
 *  not an author. An added file edited here since has a newer date than the file it came from. */
export function knownFacts(doc: Document): KnownFacts {
  const facts: KnownFacts = {
    author: doc.source_author,
    modifiedBy: doc.source_last_modified_by,
    created: doc.source_created_at,
    updated: doc.source_modified_at,
    size: doc.source_size_bytes,
  };
  if (doc.source_type !== "vault") return facts;
  // Moves with a save in the editor, and with nothing else that can happen to a document in the vault.
  const saved = doc.pm_refreshed_at ?? doc.ingested_at;
  const id = doc.source_id;
  if (!id) {
    if (saved <= doc.ingested_at) return facts;
    return { ...facts, modifiedBy: YOU, updated: saved };
  }
  const written = id.startsWith("doc:");
  const note = id.startsWith("note:");
  // A file in the cloud that became a document of PM's own, with the author it had there.
  const turned = id.startsWith("gdrive:") || id.startsWith("onedrive:");
  if (!written && !note && !turned && !id.startsWith("mod:")) return facts;
  // A link that was saved is written like any document, but its words are the site's.
  const theirs = doc.written_by === "other";
  const mine = !theirs && (written || (note && !id.startsWith("note:chat-"))) ? YOU : null;
  return {
    author: facts.author ?? mine,
    modifiedBy: facts.modifiedBy ?? mine,
    created: facts.created ?? doc.created_at ?? doc.ingested_at,
    // A note or a mod's document is taken in again each time it changes.
    updated: facts.updated ?? saved,
    size: facts.size ?? doc.byte_size,
  };
}

/** The rendered value of one fact, or {@link UNKNOWN}. Dates go through `formatDateOnly`, so they
 *  read DD-MM-YYYY like every other date in the app (and drop the year inside the current one).
 *
 *  "Updated" is distinct from "Last synced", which is about PM rather than the file. `formatBytes`
 *  renders null as "—"; this surface says Unknown instead, because a missing size means the same thing
 *  here as a missing author: a Google-native Doc has no byte size at all. */
export function sourceFactValue(doc: Document, key: SourceFactKey): string {
  const facts = knownFacts(doc);
  switch (key) {
    case "author":
    case "modifiedBy":
      return facts[key] ?? UNKNOWN;
    case "created":
    case "updated":
      return facts[key] ? formatDateOnly(facts[key]) : UNKNOWN;
    case "size":
      return facts.size == null ? UNKNOWN : formatBytes(facts.size);
  }
}

/** Whether the fact is known. */
export const sourceFactKnown = (doc: Document, key: SourceFactKey): boolean =>
  knownFacts(doc)[key] != null;

/** Every fact, always — an absent one reads "Unknown" rather than vanishing.
 *
 *  Fixed-length on purpose: on the compare cards the two sides sit next to each other, and a card
 *  that dropped its unknown rows would put "Created" on one side level with "Size" on the other. */
export function sourceFacts(doc: Document): SourceFact[] {
  return SOURCE_FACT_KEYS.map((key) => ({
    key,
    label: SOURCE_FACT_LABELS[key],
    note: SOURCE_FACT_NOTES[key],
    value: sourceFactValue(doc, key),
    known: sourceFactKnown(doc, key),
  }));
}
