// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the person's record and its editor share, as pure functions: which sections exist and which
// kinds of detail each holds, what a link may be, how a dated detail and a source are worded, and
// "Last met 12-11 (2 weeks ago)". No IPC and no clock of their own (callers hand in `today`).
//
// Contact text is untrusted (a vCard file or, later, Google wrote it), so nothing here builds markup:
// callers render what these return as React text, and the only thing that ever leaves for the OS is
// a target `linkTarget` or `mailTarget` has passed.

import { formatDate, formatDateOnly } from "./format";
import { formatPartial } from "./partialDate";
import { isSocial } from "./social";
import type { Person, PersonDetail, PersonDetailKind, PersonOrder, PersonSource } from "./types";
import { say, sayAs } from "../kit/lib/words";

// --- sections ----------------------------------------------------------------------------------------

/** The record's sections, and the editor's. `met` and `notes` hold columns, not details. */
export type SectionId =
  | "name"
  | "you"
  | "contact"
  | "social"
  | "work"
  | "dates"
  | "met"
  | "now"
  | "relations"
  | "custom"
  | "notes";

/** Which kinds of detail a section holds, in the order the section lists them. */
export const SECTION_KINDS: Record<SectionId, readonly PersonDetailKind[]> = {
  name: ["nickname", "former_name"],
  // What they are to the user; the record shows it under the name, not as a section.
  you: ["to_you"],
  contact: ["email", "phone", "address", "web"],
  // Social rows are link rows too: `detailsOfSection` tells the two apart by label and host.
  social: [],
  work: ["work", "school"],
  dates: ["date"],
  met: [],
  now: ["location"],
  relations: ["relation"],
  custom: ["custom"],
  notes: [],
};

export const SECTION_TITLES: Record<SectionId, string> = {
  name: say("Names"),
  you: say("Relation to you"),
  contact: sayAs("ways to reach a person", "Contact"),
  social: say("Social"),
  work: say("Work and school"),
  dates: say("Dates"),
  met: say("Where you met"),
  now: say("Where they are now"),
  relations: say("Their relations"),
  custom: say("Custom fields"),
  notes: say("Notes"),
};

// --- the person's own order ----------------------------------------------------------------------------

/** The sections that can move, in the usual order (`people::order` in Rust holds the same list).
 *  Names and Relation to you stay in the name block. */
export const DEFAULT_SECTIONS: readonly SectionId[] = [
  "contact",
  "social",
  "work",
  "dates",
  "met",
  "now",
  "relations",
  "custom",
  "notes",
];

/** The sections holding more than one group, which a person can put in their own order too. */
export type GroupedSection = "name" | "contact" | "work";

export const isGrouped = (id: SectionId): id is GroupedSection =>
  id === "name" || id === "contact" || id === "work";

export interface RecordOrder {
  sections: SectionId[];
  /** The groups inside Names, Contact, and Work and school. */
  name: PersonDetailKind[];
  contact: PersonDetailKind[];
  work: PersonDetailKind[];
}

/** `given` with anything unknown or repeated left out and anything missing put at the end. */
function whole<T extends string>(given: readonly string[] | undefined, all: readonly T[]): T[] {
  const known = (given ?? []).filter((id): id is T => (all as readonly string[]).includes(id));
  return [...new Set([...known, ...all])];
}

/** A person's own order, or the usual one. */
export function recordOrder(stored: PersonOrder | null | undefined): RecordOrder {
  return {
    sections: whole(stored?.sections, DEFAULT_SECTIONS),
    name: whole(stored?.name, SECTION_KINDS.name),
    contact: whole(stored?.contact, SECTION_KINDS.contact),
    work: whole(stored?.work, SECTION_KINDS.work),
  };
}

/** A section's kinds of detail, its groups in the order given. */
export function sectionKinds(id: SectionId, order: RecordOrder): readonly PersonDetailKind[] {
  return isGrouped(id) ? order[id] : SECTION_KINDS[id];
}

/** `item` swapped with its neighbour (`by` -1 earlier, +1 later) among those `shown`; unchanged when
 *  it has none that way. What isn't shown stays behind the one just ahead of it (an email stays
 *  under an address that was put above it) and behind all that it follows both now and in the
 *  `usual` order (a phone added later is not found above an email it was never moved past). Moving
 *  back restores an order reached from the usual one with the same ones shown all along; after some
 *  were added or removed it may not. */
export function movePast<T>(
  all: readonly T[],
  item: T,
  by: -1 | 1,
  shown: readonly T[],
  usual: readonly T[],
): T[] {
  const visible = all.filter((x) => shown.includes(x));
  const at = visible.indexOf(item);
  const neighbour = at < 0 ? undefined : visible[at + by];
  if (neighbour === undefined) return [...all];
  const next = visible.map((x) => (x === item ? neighbour : x === neighbour ? item : x));
  // In the order held now, so those not shown also keep their order among themselves.
  for (const [i, hidden] of all.entries()) {
    if (shown.includes(hidden)) continue;
    const usually = usual.slice(0, usual.indexOf(hidden));
    const ahead = all
      .slice(0, i)
      .filter((x, j) => j === i - 1 || !shown.includes(x) || usually.includes(x));
    next.splice(Math.max(-1, ...ahead.map((x) => next.indexOf(x))) + 1, 0, hidden);
  }
  return next;
}

/** A section's title on this record: yours does not speak of you as somebody else. */
export function sectionTitle(id: SectionId, isMe: boolean | undefined): string {
  if (isMe && id === "now") return say("Where you are now");
  if (isMe && id === "relations") return say("Your relations");
  return SECTION_TITLES[id];
}

/** The section a kind of detail belongs to. */
export function sectionOfKind(kind: PersonDetailKind): SectionId {
  for (const id of Object.keys(SECTION_KINDS) as SectionId[]) {
    if (SECTION_KINDS[id].includes(kind)) return id;
  }
  return "custom";
}

/** The details of `kinds`, grouped by kind in the order given and in their own order within a kind
 *  (the backend numbers each kind from 0, and 0 is the primary). */
export function detailsOfKinds(
  person: Pick<Person, "details">,
  kinds: readonly PersonDetailKind[],
): PersonDetail[] {
  return kinds.flatMap((k) =>
    person.details
      .filter((d) => d.kind === k)
      .sort((a, b) => a.position - b.position || a.id - b.id),
  );
}

/** What one section lists: its kinds, with the link rows split between Contact and Social, and its
 *  groups in the person's own order. */
export function detailsOfSection(
  person: Pick<Person, "details" | "order">,
  id: SectionId,
): PersonDetail[] {
  const social = (d: PersonDetail) => d.kind === "web" && isSocial(d.label, d.value);
  if (id === "social") return detailsOfKinds(person, ["web"]).filter(social);
  const kinds = sectionKinds(id, recordOrder(person.order));
  return detailsOfKinds(person, kinds).filter((d) => !social(d));
}

/** Whether a section has anything to show on this person. */
export function sectionHasContent(person: Person, id: SectionId): boolean {
  switch (id) {
    case "met":
      return person.met_where.trim() !== "" || !!person.met_on;
    case "notes":
      return person.notes.trim() !== "";
    case "dates":
      return !!person.birthday || detailsOfKinds(person, SECTION_KINDS.dates).length > 0;
    case "relations":
      return detailsOfSection(person, id).length > 0 || !!person.related_to?.length;
    default:
      return detailsOfSection(person, id).length > 0;
  }
}

/** The sections "Add details" offers: the ones the person has nothing in yet, in the record's order. */
export function emptySections(person: Person): SectionId[] {
  const order: SectionId[] = ["you", ...recordOrder(person.order).sections];
  // You have no relation to yourself, and did not meet yourself.
  // Being a relation of somebody else is no relation of their own.
  const own: Person = { ...person, related_to: [] };
  const out = order.filter(
    (id) => !(person.is_me && (id === "you" || id === "met")) && !sectionHasContent(own, id),
  );
  // Nicknames and former names show in the name block, so they are offered here, not as a section.
  if (!sectionHasContent(person, "name")) out.push("name");
  return out;
}

// --- what a value may open ---------------------------------------------------------------------------

/** The address to hand to the OS for a web value, or null when the value is not one to open: only
 *  `http://`, `https://` and `mailto:` ever are, and only when it parses and holds no space or
 *  control character. A handle ("@ada_example"), a bare domain and `javascript:` are all null, and
 *  show as text with a Copy button. */
export function linkTarget(value: string): string | null {
  const v = value.trim();
  // Spaces and control characters are checked by code, not by a regex literal that names them
  // (the linter's no-control-regex rule rightly distrusts those).
  if (v === "" || /\s/.test(v) || [...v].some((c) => c < " " || c === "\u007f")) return null;
  const web = /^https?:\/\/[^/?#]/i.test(v);
  const mail = /^mailto:[^?#]/i.test(v);
  if (!web && !mail) return null;
  try {
    const url = new URL(v);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? v : null;
  } catch {
    return null;
  }
}

/** `mailto:` for an email address, or null when it holds anything that could become a second
 *  header of the message (`?`, `&`, a space) or isn't one `name@host`. */
export function mailTarget(email: string): string | null {
  const v = email.trim();
  return /^[^\s@?#&<>"'%]+@[^\s@?#&<>"'%]+$/.test(v) ? `mailto:${v}` : null;
}

/** What the toast says after Copy: "Phone number copied". */
export function copiedWords(kind: PersonDetailKind): string {
  switch (kind) {
    case "email":
      return say("Email address copied");
    case "phone":
      return say("Phone number copied");
    case "address":
      return say("Address copied");
    case "web":
      return say("Link copied");
    default:
      return say("Copied");
  }
}

// --- words -------------------------------------------------------------------------------------------

/** How long before `today` a day was, in a few words; null when it is still ahead. */
export function agoText(day: Date, today: Date): string | null {
  const a = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
  const b = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((b - a) / 86_400_000);
  if (days < 0) return null;
  if (days === 0) return say("today");
  if (days === 1) return say("yesterday");
  if (days < 14) return say("{days} days ago", { days });
  // 61, not 60: day 60 is the first whole month by the divisor below, and "1 months" is wrong.
  if (days < 61) return say("{floor} weeks ago", { floor: Math.floor(days / 7) });
  if (days < 365) return say("{floor} months ago", { floor: Math.floor(days / 30.44) });
  const years = Math.floor(days / 365.25);
  return years <= 1 ? say("a year ago") : say("{years} years ago", { years });
}

/** "Last met 12-11 (2 weeks ago)", or "Not met yet" with no meeting on record. */
export function lastMetLine(lastMet: string | null | undefined, today: Date): string {
  if (!lastMet) return say("Not met yet");
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(lastMet);
  if (!m) return say("Last met {lastMet}", { lastMet: formatDate(lastMet) });
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const ago = agoText(day, today);
  return say("Last met {lastMet}{x}", {
    lastMet: formatDateOnly(lastMet),
    x: ago ? ` (${ago})` : "",
  });
}

/** A dated detail's span: "03-2019 to now", "2008 to 2012", "since 03-2026" (a place), or "" with
 *  neither date. `current` stands in for a missing end ("to now"). */
export function rangeText(d: Pick<PersonDetail, "kind" | "from_date" | "to_date" | "is_current">) {
  const from = d.from_date ? formatPartial(d.from_date) : "";
  const to = d.to_date ? formatPartial(d.to_date) : d.is_current ? say("now") : "";
  if (d.kind === "location") return from ? say("since {date}", { date: from }) : "";
  // A job with no start that is still going is "current", not "until now".
  if (!from && !d.to_date && d.is_current) return say("current");
  if (from && to) return say("{from} to {to}", { from, to });
  if (from) return sayAs("a day onwards", "from {date}", { date: from });
  if (to) return say("until {date}", { date: to });
  return "";
}

/** One source row of the record: "Imported from a file on 12-11". A provider this build doesn't
 *  know gets a plain line that says nothing about it. */
export function sourceLine(source: Pick<PersonSource, "provider" | "created_at">): string {
  // With its year, as in the spec's example: `formatDate` would drop it for an import this year.
  const at = new Date(source.created_at);
  const on = Number.isNaN(at.getTime())
    ? formatDate(source.created_at)
    : `${String(at.getDate()).padStart(2, "0")}-${String(at.getMonth() + 1).padStart(2, "0")}-${at.getFullYear()}`;
  return source.provider === "vcard"
    ? say("Imported from a file on {on}", { on })
    : say("Linked from another address book on {on}", { on });
}
