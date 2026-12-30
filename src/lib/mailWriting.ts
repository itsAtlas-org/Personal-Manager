// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the assistant used for a mail it wrote (#1498), in words, as pure functions. What it may look at is
// decided in Rust (assistant/letters.rs); this only says it.

import { formatDateOnly } from "./format";
import type { MailWritten, MailWrittenFrom } from "./types";

/** "Thursday 31-12-2026": the name of the day too, so that a wrong date is easy to spot. */
export function dayWords(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return day;
  const name = at.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  return `${name} ${formatDateOnly(day)}`;
}

/** A detail as the assistant got it, said to the person. That the mail goes to them they know. */
const toTheReader = (detail: string) =>
  detail === "the mail goes to them"
    ? ""
    : detail === "this is the user"
      ? "you"
      : detail.replace(/^the user's /, "your ");

/** One line for each thing PM looked up: what it is, and what stands there. */
export function usedWords(one: MailWrittenFrom): { what: string; says: string } {
  switch (one.what) {
    case "mails":
      return {
        what: one.count === 1 ? "The mail before it" : `The ${one.count} mails before it`,
        says: "",
      };
    case "person":
      return { what: one.name, says: one.details.map(toTheReader).filter(Boolean).join(", ") };
    case "day":
      return {
        what: dayWords(one.day),
        says:
          one.events.length === 0
            ? "nothing on your calendar"
            : one.events.map((e) => `${e.when} ${e.title}`).join(", "),
      };
  }
}

/** Who saw it: a day the assistant wasn't given is there for the person to check. */
export const seenWords = (one: MailWrittenFrom) =>
  one.what === "day" && !one.given
    ? "only you see this"
    : one.used
      ? "used"
      : "the assistant saw this";

/** What in the text nobody gave, as long as it stands there. */
export const stillUnsaid = (written: MailWritten, text: string) =>
  written.unsaid.filter((words) => !written.text.includes(words) || text.includes(words));
