// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the vCard import and export dialogs say (spec 5.2, 5.3 and 9.2), as pure functions: what the
// header's Import… offers, the preview's lines for each count and warning, the result of an import,
// who an export covers and what it wrote. No IPC and no clock, so each is tested alone. The rules
// (what matches, what is kept, what a file may hold) live in Rust (`people::import`,
// `people::export`); this file only words them. Every number arrives as a count: the file's name
// and the people's names are the only text of anyone's own, and the dialogs render them as React
// text.

import { inEnglish } from "./said";
import type {
  PeopleExportDone,
  PeopleExportScope,
  PeopleFilter,
  PeopleImportPreview,
  PeopleImportResult,
  PeopleImportWarningKind,
  PeopleNetwork,
} from "./types";
import { say, sayCommas, sayCount } from "../kit/lib/words";

/** "1 person", "2 people". */
export const peopleCount = (n: number) => sayCount(n, "{n} person", "{n} people");

/** What the backend says when a held preview can no longer be used (`people::import::STALE`). The
 *  dialog offers to pick the file again when it sees this. */
export const STALE_PREVIEW_START = "That file was read a while ago";

/** The backend's refusal of an old, replaced or foreign preview, as it words it. */
export const isStalePreview = (err: unknown): boolean =>
  typeof err === "string" && inEnglish(err).startsWith(STALE_PREVIEW_START);

// --- the header's Import… menu ---------------------------------------------------------------------

/** One way in that Import… offers. */
export interface ImportSource {
  key: "vcard" | PeopleNetwork | "snapchat" | "mail" | "google" | "icloud" | "microsoft";
  label: string;
  /** A quieter second line, for a choice that leaves People. */
  hint: string | null;
  /** "file" opens the vCard dialog (and its file picker), a network's name the window for its export, "mail" whom the person writes to;
   *  "settings" opens Settings at the provider's Contacts, where an account is linked: linking needs the
   *  provider's sign-in and the Copy once or Keep in sync choice, which live there and nowhere else. */
  opens: "file" | PeopleNetwork | "snapchat" | "mail" | "settings";
}

/** What Import… offers. An account's choice is only there when the tab can open Settings, and it
 *  says what it does: a linked account in Keep in sync isn't imported, it syncs, so once one is
 *  linked the choice names its settings instead of a link. */
export function importSources(state: {
  googleLinked: boolean;
  appleLinked: boolean;
  outlookLinked: boolean;
  canOpenSettings: boolean;
}): ImportSource[] {
  const sources: ImportSource[] = [
    { key: "vcard", label: say("From a vCard file…"), hint: null, opens: "file" },
    { key: "linkedin", label: say("From a LinkedIn export…"), hint: null, opens: "linkedin" },
    { key: "instagram", label: say("From an Instagram export…"), hint: null, opens: "instagram" },
    { key: "snapchat", label: say("From a Snapchat export…"), hint: null, opens: "snapchat" },
    { key: "mail", label: say("From the mail you sent…"), hint: null, opens: "mail" },
  ];
  if (state.canOpenSettings) {
    sources.push({
      key: "google",
      label: state.googleLinked ? say("Google Contacts settings…") : say("Link Google Contacts…"),
      hint: say("Opens Settings"),
      opens: "settings",
    });
    sources.push({
      key: "icloud",
      label: state.appleLinked ? say("Apple Contacts settings…") : say("Link Apple Contacts…"),
      hint: say("Opens Settings"),
      opens: "settings",
    });
    sources.push({
      key: "microsoft",
      label: state.outlookLinked
        ? say("Outlook Contacts settings…")
        : say("Link Outlook Contacts…"),
      hint: say("Opens Settings"),
      opens: "settings",
    });
  }
  return sources;
}

// --- the preview ------------------------------------------------------------------------------------

/** "{n} people in {file}": the preview's heading. */
export function previewHeading(p: Pick<PeopleImportPreview, "people" | "file_name">): string {
  return p.file_name
    ? say("{people} in {fileName}", { people: peopleCount(p.people), fileName: p.file_name })
    : say("{people} in this file", { people: peopleCount(p.people) });
}

/** The warnings other than "no name" (which has its own count on the preview), in plain words. */
const WARNING_WORDS: Record<Exclude<PeopleImportWarningKind, "no_name">, (n: number) => string> = {
  bad_encoding: (n) =>
    sayCount(
      n,
      "1 line wasn't in a text encoding PM could be sure of, so PM read it as plain Western text.",
      "{n} lines weren't in a text encoding PM could be sure of, so PM read them as plain Western text.",
    ),
  value_cut: (n) =>
    sayCount(n, "1 very long value was cut short.", "{n} very long values were cut short."),
  bad_date: (n) =>
    sayCount(
      n,
      "1 date couldn't be read, so it was kept as written or left out.",
      "{n} dates couldn't be read, so they were kept as written or left out.",
    ),
  unfinished_card: (n) =>
    sayCount(
      n,
      "1 card stopped before its end. PM read as much as it could.",
      "{n} cards stopped before their end. PM read as much as it could.",
    ),
  too_many_properties: (n) =>
    sayCount(
      n,
      "1 card had more details than PM keeps, so the extra ones were left out.",
      "{n} cards had more details than PM keeps, so the extra ones were left out.",
    ),
  too_many_details: (n) =>
    sayCount(
      n,
      "1 card had more details or labels than one person holds, so the extra ones were left out.",
      "{n} cards had more details or labels than one person holds, so the extra ones were left out.",
    ),
  unreadable_line: (n) =>
    sayCount(
      n,
      "1 line inside a card couldn't be read and was skipped.",
      "{n} lines inside cards couldn't be read and were skipped.",
    ),
};

/** Property names in a vCard file, in words, for the "left out" line. Photos have their own line. */
const IGNORED_WORDS: Record<string, string> = {
  LOGO: say("logos"),
  SOUND: say("sounds"),
  KEY: say("keys"),
  SOURCE: say("source links"),
  FBURL: "free/busy links",
  CALURI: say("calendar links"),
  GEO: say("map positions"),
  TZ: say("time zones"),
  PRODID: say("the program that made the file"),
  "X-ABUID": say("address book ids"),
  // A card set aside as a group or a place says so on one of these lines (`KIND` is the standard
  // one, the X- pair is Apple's): the counts are of such cards and of the people listed in them.
  KIND: say("group and place cards"),
  "X-ADDRESSBOOKSERVER-KIND": say("lists of people"),
  "X-ADDRESSBOOKSERVER-MEMBER": say("list members"),
};

/** The most kinds the "left out" line names before it says how many more there were. */
const IGNORED_SHOWN = 6;

/** What the file held that PM doesn't keep, or null when there is nothing to say. Photos are said
 *  on their own line, so they are left out here. */
export function ignoredLine(ignored: readonly { name: string; count: number }[]): string | null {
  const rows = ignored.filter((i) => i.name !== "PHOTO" && i.count > 0);
  if (rows.length === 0) return null;
  const shown = rows.slice(0, IGNORED_SHOWN).map((i) => {
    const words =
      IGNORED_WORDS[i.name] ??
      (i.name.startsWith("X-") ? say("{name} fields", { name: i.name }) : i.name);
    return `${words} (${i.count})`;
  });
  const more = rows.length - shown.length;
  return more > 0
    ? sayCount(
        more,
        "Left out, because PM doesn't keep them: {join}, and {n} more kind.",
        "Left out, because PM doesn't keep them: {join}, and {n} more kinds.",
        { join: sayCommas(shown) },
      )
    : say("Left out, because PM doesn't keep them: {join}.", { join: sayCommas(shown) });
}

/** One line the preview shows below its heading. `tone` is `warn` for something the person may want
 *  to know went wrong or was left out, `info` for how the file compares with PM. */
export interface PreviewLine {
  key: string;
  text: string;
  tone: "info" | "warn";
}

/** Every line under the preview's heading, in order: how the file compares with PM, then what was
 *  skipped or left out. A zero count is never a line. */
export function previewLines(p: PeopleImportPreview): PreviewLine[] {
  const lines: PreviewLine[] = [];
  const add = (key: string, text: string, tone: PreviewLine["tone"] = "info") =>
    lines.push({ key, text, tone });

  if (p.already > 0) {
    add(
      "already",
      sayCount(
        p.already,
        "{n} is already in PM. PM takes what is new in the file, and asks where you changed the same thing.",
        "{n} are already in PM. PM takes what is new in the file, and asks where you changed the same thing.",
      ),
    );
  }
  if (p.from_trash > 0) {
    add(
      "trash",
      p.from_trash === 1
        ? say("1 of them is in Trash, and comes back.")
        : say("{fromTrash} of them are in Trash, and come back.", { fromTrash: p.from_trash }),
    );
  }
  if (p.look_alike > 0) {
    add(
      "alike",
      p.look_alike === 1
        ? say("1 looks like someone you have. You can merge them after the import.")
        : say("{lookAlike} look like people you have. You can merge them after the import.", {
            lookAlike: p.look_alike,
          }),
    );
  }
  if (p.no_name > 0) {
    add(
      "noname",
      p.no_name === 1
        ? say("1 card had no name, email or phone and was skipped.")
        : say("{noName} cards had no name, email or phone and were skipped.", {
            noName: p.no_name,
          }),
      "warn",
    );
  }
  if (p.repeated > 0) {
    add(
      "repeated",
      p.repeated === 1
        ? say("1 card repeated an earlier card's id, so it was added as a new person.")
        : say("{repeated} cards repeated an earlier card's id, so they were added as new people.", {
            repeated: p.repeated,
          }),
      "warn",
    );
  }
  for (const w of p.warnings) {
    if (w.kind === "no_name" || w.count <= 0) continue;
    const words = WARNING_WORDS[w.kind];
    // A kind this build doesn't know (a newer backend) is skipped, never shown as a raw word.
    if (words) add(`w-${w.kind}`, words(w.count), "warn");
  }
  if (!p.complete) {
    add(
      "incomplete",
      say(
        "The file ended early or went past what PM reads at once, so some people may be missing.",
      ),
      "warn",
    );
  }
  if (p.photos > 0)
    add("photos", sayCount(p.photos, "{n} photo comes along.", "{n} photos come along."));
  if (p.photos_left > 0)
    add(
      "photos-left",
      sayCount(
        p.photos_left,
        "{n} photo is left out: it is only a web address, which PM never opens from a file, or nothing PM can read.",
        "{n} photos are left out: they are only web addresses, which PM never opens from a file, or nothing PM can read.",
      ),
      "warn",
    );
  const ignored = ignoredLine(p.ignored);
  if (ignored) add("ignored", ignored);
  return lines;
}

// --- the result of an import -------------------------------------------------------------------------

/** One person PM kept its own details for: "Ada Example: birthday, notes". */
export const keptLine = (k: { name: string; fields: readonly string[] }) =>
  say("{name}: {text}", { name: k.name, text: sayCommas(k.fields) });

/** "Imported {n} people." and, when some were already there, how that split. */
export function importedLine(r: PeopleImportResult): string {
  const total = r.added + r.updated + r.unchanged;
  const head = say("Imported {total}.", { total: peopleCount(total) });
  const already = r.updated + r.unchanged;
  if (already === 0) return head;
  const parts = [say("{added} new", { added: r.added })];
  if (r.updated > 0) parts.push(say("{updated} updated", { updated: r.updated }));
  if (r.unchanged > 0) parts.push(say("{unchanged} already complete", { unchanged: r.unchanged }));
  return `${head} ${sayCommas(parts)}.`;
}

/** The most kept notes (and restored names) the result lists before it says how many more. */
export const KEPT_SHOWN = 12;

/** The people who came back from Trash, named: "2 people came back from Trash: Ada, Ben." A long
 *  list names the first few and says how many more. */
export function restoredLine(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const head =
    names.length === 1
      ? say("1 person came back")
      : say("{n} people came back", { n: names.length });
  const more = names.length - KEPT_SHOWN;
  const shown = sayCommas(names.slice(0, KEPT_SHOWN));
  return more > 0
    ? say("{head} from Trash: {shown}, and {more} more.", { head, shown, more })
    : say("{head} from Trash: {shown}.", { head, shown });
}

// --- export ---------------------------------------------------------------------------------------------

/** One way to say who an export covers. `count` is how many people it holds when known; a scope
 *  that doesn't know yet carries the filter to count it with. */
export interface ExportChoice {
  key: string;
  scope: PeopleExportScope;
  /** "Everyone" or "People labelled Friends". */
  label: string;
  count: number | null;
  /** How to count the people when `count` is null. */
  filter: PeopleFilter | null;
}

/** "Export 3 people", or plain "Export people" while the count isn't known. */
export const exportTitle = (count: number | null) =>
  count === null ? say("Export people") : say("Export {count}", { count: peopleCount(count) });

/** The choices the header's Export… offers. Looking at one label offers that label's people first
 *  and everyone second; any other view offers everyone (the filter is a way to look, not a scope). */
export function headerExportChoices(
  filter: PeopleFilter,
  /** The label looked at; its people are those of the labels under it too. */
  label: { name: string; hasBelow: boolean } | null,
  visible: { count: number; searching: boolean },
): ExportChoice[] {
  const everyone = (count: number | null): ExportChoice => ({
    key: "all",
    scope: "All",
    label: say("Everyone"),
    count,
    filter: "All",
  });
  if (typeof filter === "object" && "Label" in filter) {
    return [
      {
        key: "label",
        scope: { Label: filter.Label },
        label: label?.hasBelow
          ? say("People labelled {x}, or a label under it", { x: label?.name ?? say("this label") })
          : say("People labelled {x}", { x: label?.name ?? say("this label") }),
        count: visible.searching ? null : visible.count,
        filter: { Label: filter.Label },
      },
      everyone(null),
    ];
  }
  return [everyone(filter === "All" && !visible.searching ? visible.count : null)];
}

/** The choice of a selection: exactly these people. */
export function selectionExportChoice(ids: readonly number[]): ExportChoice {
  return {
    key: "ids",
    scope: { Ids: [...ids] },
    label: ids.length === 1 ? say("The person you ticked") : say("The people you ticked"),
    count: ids.length,
    filter: null,
  };
}

/** What an export wrote: "Exported 3 people." The files are named beneath it, by the dialog. */
export const exportedLine = (done: Pick<PeopleExportDone, "people">) =>
  say("Exported {people}.", { people: peopleCount(done.people) });
