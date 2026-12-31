// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's list of flights, trains and stays out of two places: the calendars and the mail. The same flight is
// often in both, since Gmail puts it in the calendar out of the mail. Then the mail's stands for the two,
// which knows more.

import type { MailBooking, ModBooking } from "../../lib/modsTypes";
import { say } from "../../kit/lib/words";
import { said } from "../../lib/said";

export interface Line {
  /** Every id that a tick on it means, its own first. */
  keys: readonly string[];
  /** Its id for the command that hands it over, and whose id that is. */
  id: string;
  of: "calendar" | "mail";
  kind: ModBooking["kind"];
  title: string;
  place: string | null;
  from: ModBooking["from"];
  to: ModBooking["to"];
  /** Where PM has it from, in words. */
  source: string;
}

const letters = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, "").toUpperCase();

/** Whether an event is about that booking: a stay of the same nights, or a journey of the same day with its
 *  number or its hour. */
function isSame(event: ModBooking, mail: MailBooking): boolean {
  if (event.kind !== mail.kind || event.from.day !== mail.from.day) return false;
  if (event.kind === "stay") return event.to.day === mail.to.day;
  if (mail.number !== null && letters(event.title).includes(letters(mail.number))) return true;
  return event.from.time !== null && event.from.time === mail.from.time;
}

/** All of them, the latest first. */
export function linesOf(events: readonly ModBooking[], mails: readonly MailBooking[]): Line[] {
  const left = new Set(events);
  const mailed = mails.map((mail): Line => {
    const same = [...left].find((event) => isSame(event, mail));
    if (same) left.delete(same);
    const { id, kind, title, place, from, to, account } = mail;
    return {
      keys: [`mail ${id}`, ...(same ? [`calendar ${same.id}`] : [])],
      ...{ id, of: "mail", kind, place, from, to },
      // A stay's is the hotel's own name.
      title: kind === "stay" ? title : said(title),
      source: say("Mail to {account}", { account }),
    };
  });
  const own = [...left].map(({ id, kind, title, place, from, to, gmail, calendar }): Line => ({
    keys: [`calendar ${id}`],
    ...{ id, of: "calendar", kind, title, place, from, to },
    source: gmail ? say("{calendar}, from Gmail", { calendar }) : calendar,
  }));
  const begins = ({ from }: Line) => `${from.day} ${from.time ?? ""}`;
  return [...mailed, ...own].sort((a, b) =>
    begins(a) < begins(b) ? 1 : begins(a) > begins(b) ? -1 : 0,
  );
}
