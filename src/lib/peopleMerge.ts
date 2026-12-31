// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the duplicate review and the merge dialog say, as pure functions: the reason a pair was
// flagged in a plain sentence, the rows both cards draw so their labels line up, the "Nothing
// differs" group and its preview line, and the merge dialog's body. No IPC and no clock of their
// own (callers hand in `today`), so each is tested alone. The rules themselves (what differs, what a
// merge would lose) live in Rust (`people::merge`): this file only words and arranges them.

import { describeBirthdayChoice, formatPartial } from "./partialDate";
import { labelWords } from "./people";
import { relationWord } from "./relations";
import type {
  DupeCard,
  DupePair,
  DupeReason,
  DupesReport,
  MergeDiffers,
  PeopleMergePreview,
} from "./types";
import { say, sayAs, sayCount, sayList } from "../kit/lib/words";

/** The reason, as the pair shows it ("Same email"). */
export const REASON_WORDS: Record<DupeReason, string> = {
  Email: say("Same email"),
  Phone: say("Same phone number"),
  Name: say("Same name"),
  Similar: say("Similar name"),
};

const REASON_SENTENCE: Record<DupeReason, string> = {
  Email: say("They have the same email address."),
  Phone: say("They have the same phone number."),
  Name: say("They have the same name."),
  Similar: say("Their names are alike, like Sam and Samuel."),
};

/** Why a pair was flagged, as sentences, strongest first. A reason is never a score. */
export function reasonSentence(reasons: readonly DupeReason[]): string {
  return reasons.map((r) => REASON_SENTENCE[r]).join(" ");
}

/** The pair's reasons as short labels ("Same email · Same name"). */
export function reasonLabels(reasons: readonly DupeReason[]): string {
  return reasons.map((r) => REASON_WORDS[r]).join(" · ");
}

/** "Possible duplicates (3)"; plain "Possible duplicates" when none were found but the scan skipped
 *  something or some pairs are hidden (else an incomplete scan would look clean, and "Show them
 *  again", which lives in the panel, could not be reached); null otherwise (the button isn't drawn). */
export function duplicatesButtonLabel(report: DupesReport | null): string | null {
  if (report === null) return null;
  const n = report.pairs.length;
  if (n > 0) return say("Possible duplicates ({n})", { n });
  const incomplete = report.skipped.length > 0 || report.cut_short;
  return incomplete || report.hidden > 0 ? say("Possible duplicates") : null;
}

/** The report as the panel shows it: pairs that merge with nothing lost, and the rest. A pair whose
 *  reasons include "Similar name" never joins the first group (the backend already says so; this
 *  repeats it so a stale or hand-built report can't). */
export function groupPairs(report: DupesReport): { identical: DupePair[]; rest: DupePair[] } {
  const identical: DupePair[] = [];
  const rest: DupePair[] = [];
  for (const p of report.pairs) {
    (p.nothing_differs && !p.reasons.includes("Similar") ? identical : rest).push(p);
  }
  return { identical, rest };
}

/** The "Nothing differs" preview line: "12 pairs merge with nothing lost. 4 are left for you." When
 *  Google or iCloud contacts would be updated by it (counted in Rust for the accounts that are
 *  sending), it says so too (I-16: a send is confirmed). */
export function nothingDiffersLine(
  identical: number,
  rest: number,
  googleLinks = 0,
  icloudLinks = 0,
): string {
  const lost = sayCount(
    identical,
    "1 pair merges with nothing lost.",
    "{n} pairs merge with nothing lost.",
  );
  const left = rest === 1 ? say("1 is left for you.") : say("{rest} are left for you.", { rest });
  return googleLinks + icloudLinks > 0
    ? `${lost} ${left} ${updatedWords(googleLinks, icloudLinks)}`
    : `${lost} ${left}`;
}

/** "1 Google contact" / "3 iCloud contacts". */
const contactsOfWords = (n: number, place: string) =>
  sayCount(n, "{n} {place} contact", "{n} {place} contacts", { place });

/** "3 Google contacts will be updated to match." / "1 Google contact and 2 iCloud contacts will be
 *  updated to match." */
function updatedWords(google: number, icloud: number): string {
  const said = [
    google > 0 && contactsOfWords(google, "Google"),
    icloud > 0 && contactsOfWords(icloud, "iCloud"),
  ].filter((x) => typeof x === "string");
  return say("{join} will be updated to match.", { join: sayList(said) });
}

/** What the merge dialog says about Google and iCloud, or null when sending is off or neither person
 *  is linked: the spec's "Both Google contacts will be updated to match." for two, the count for
 *  more, and "Its Google contact…" for one (a send is confirmed whatever its size). The changes
 *  themselves go only after the Undo strip has gone. */
export function mergeUpdatesLine(p: PeopleMergePreview): string | null {
  const total = p.google_links + p.icloud_links;
  if (total <= 0) return null;
  if (p.google_links === 1 && p.icloud_links === 1) {
    return say("Its Google and iCloud contacts will be updated to match.");
  }
  if (p.google_links > 0 && p.icloud_links > 0) {
    return updatedWords(p.google_links, p.icloud_links);
  }
  const place = p.google_links > 0 ? "Google" : "iCloud";
  if (total === 1) return say("Its {place} contact will be updated to match.", { place });
  if (total === 2) return say("Both {place} contacts will be updated to match.", { place });
  return updatedWords(p.google_links, p.icloud_links);
}

/** The hidden-pairs line: "2 pairs you said aren't the same person are hidden." */
export function hiddenLine(n: number): string {
  return n === 1
    ? say("1 pair you said isn't the same person is hidden.")
    : say("{n} pairs you said aren't the same person are hidden.", { n });
}

/** What the scan did not check, in words, or null when it checked everything. A report that skipped
 *  anything is never presented as clean. */
export function incompleteLine(report: DupesReport): string | null {
  const parts: string[] = [];
  if (report.skipped.length > 0) {
    const n = report.skipped.length;
    parts.push(
      sayCount(
        n,
        "PM didn't compare 1 very large group of people who share one email, number or name, so this list may be missing some.",
        "PM didn't compare {n} very large groups of people who share one email, number or name, so this list may be missing some.",
      ),
    );
  }
  if (report.cut_short) {
    parts.push(say("PM stopped at the first pairs it found, so there may be more."));
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

// --- the side-by-side grid -------------------------------------------------------------------------

/** One row of the side-by-side grid: a label and what each person has under it (nothing is an empty
 *  list, drawn as a dash, so an unknown on one side never shifts the other out of step). */
export interface CardRow {
  key: string;
  label: string;
  left: string[];
  right: string[];
}

const KIND_LABEL: Record<string, string> = {
  to_you: say("Relation to you"),
  email: say("Email"),
  phone: say("Phone"),
  address: say("Address"),
  web: sayAs("a web address", "Links"),
  work: say("Work"),
  school: say("School"),
  nickname: say("Nickname"),
  former_name: say("Former name"),
  date: say("Other dates"),
  relation: say("Their relations"),
  custom: say("Custom fields"),
  location: say("Where they are now"),
};

/** The kinds in the order the grid lists them. */
const KIND_ORDER = Object.keys(KIND_LABEL);

function metText(card: DupeCard): string[] {
  const when = card.met_on ? formatPartial(card.met_on) : "";
  const text = [card.met_where, when].filter(Boolean).join(", ");
  return text ? [text] : [];
}

function detailTexts(card: DupeCard, kind: string): string[] {
  return card.details
    .filter((d) => d.kind === kind)
    .map((d) => {
      const value = kind === "to_you" ? relationWord(d.value) : d.value;
      return d.label.trim() ? `${value} (${labelWords(d.label)})` : value;
    });
}

/** Every row both cards draw, in one order, so the labels line up whatever either side holds. A
 *  row appears when either person has something for it; the name, birthday, where you met and the
 *  note always appear (they are what a merge asks about). */
export function cardRows(a: DupeCard, b: DupeCard, today: Date): CardRow[] {
  const born = (c: DupeCard) => {
    const text = describeBirthdayChoice(c.birthday, today, c.leap_day);
    return text ? [text] : [];
  };
  const note = (c: DupeCard) => (c.note.trim() ? [c.note.trim()] : []);
  const rows: CardRow[] = [
    { key: "birthday", label: say("Birthday"), left: born(a), right: born(b) },
    { key: "met", label: say("Where you met"), left: metText(a), right: metText(b) },
  ];
  for (const kind of KIND_ORDER) {
    const left = detailTexts(a, kind);
    const right = detailTexts(b, kind);
    if (left.length > 0 || right.length > 0) {
      rows.push({ key: kind, label: KIND_LABEL[kind], left, right });
    }
  }
  rows.push({ key: "notes", label: say("Notes"), left: note(a), right: note(b) });
  return rows;
}

// --- the merge dialog ----------------------------------------------------------------------------------

/** The dialog's body sentence with the counts of the merged record. When nothing differs it says
 *  nothing is dropped instead of asking for choices. */
export function mergeBody(p: PeopleMergePreview): string {
  const moved = say("Everything from both moves to one record: {details}, {timeline}, {labels}.", {
    details: sayCount(p.details, "{n} detail", "{n} details"),
    timeline: sayCount(p.timeline, "{n} timeline entry", "{n} timeline entries"),
    labels: sayCount(p.labels, "{n} label", "{n} labels"),
  });
  if (p.differs.name || p.differs.birthday || p.differs.met || p.differs.notes) {
    return say(
      "{moved} Where they differ, choose which to keep. The one you don't choose is dropped.",
      { moved },
    );
  }
  if (p.lossless) return say("{moved} Nothing differs, so nothing is dropped.", { moved });
  // Nothing to choose, but a detail both have (the same one, maybe spelled or dated another way) is
  // kept once: say so rather than promise nothing is dropped.
  return p.details_dropped > 0
    ? sayCount(
        p.details_dropped,
        "{moved} Nothing needs a choice. {n} detail is the same on both and kept once.",
        "{moved} Nothing needs a choice. {n} details are the same on both and kept once.",
        { moved },
      )
    : say("{moved} Nothing needs a choice.", { moved });
}

/** The dialog's second line: the project links and the places they came from (a vCard file, a
 *  Google contact) that move too, so every link is seen to be kept. Null when there are none. */
export function mergeExtrasLine(p: PeopleMergePreview): string | null {
  const parts: string[] = [];
  if (p.projects > 0) parts.push(sayCount(p.projects, "{n} project link", "{n} project links"));
  if (p.sources > 0)
    parts.push(sayCount(p.sources, "{n} place they came from", "{n} places they came from"));
  return parts.length > 0 ? say("Also {join}, all kept.", { join: sayList(parts) }) : null;
}

/** The fields that differ, in the order the dialog asks about them. */
export function differingFields(d: MergeDiffers): ("name" | "birthday" | "met" | "notes")[] {
  const out: ("name" | "birthday" | "met" | "notes")[] = [];
  if (d.name) out.push("name");
  if (d.birthday) out.push("birthday");
  if (d.met) out.push("met");
  if (d.notes) out.push("notes");
  return out;
}

/** The strip's words after one merge ("Merged into Sam Reed."), or after a batch ("Merged 3
 *  duplicates."). */
export function mergedNotice(done: { display_name: string; merged: number }): string {
  return done.merged === 1
    ? say("Merged into {displayName}.", { displayName: done.display_name })
    : say("Merged {merged} duplicates.", { merged: done.merged });
}

/** How many pairs a batch names: "Merge these 12". */
export const mergeTheseLabel = (n: number) => say("Merge these {n}", { n });
