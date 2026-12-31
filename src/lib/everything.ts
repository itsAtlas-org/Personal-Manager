// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Link everything at once": one page at Google or Microsoft for an account's calendar, contacts, files and
// mail, with the right to change things there. What Settings and setup both say about it, and the APIs a
// person's own Google project needs for it.

import { calendarApiDisabled } from "./calendarApiDisabled";
import { contactsApiDisabled } from "./contactsApiDisabled";
import { listed } from "./labelChangeWords";
import { gmailApiOff } from "./mail";
import { GOOGLE_PAGES } from "./providerPages";
import type { AccountLeft, AccountService, LinkedEverything } from "./types";
import { say } from "../kit/lib/words";

export type SignInCompany = "Google" | "Microsoft";

/** In the order PM links them. */
export const ACCOUNT_SERVICES: readonly AccountService[] = [
  "calendar",
  "contacts",
  "files",
  "mail",
];

/** What each company calls them. */
export const SERVICE_NAMES: Record<SignInCompany, Record<AccountService, string>> = {
  Google: {
    calendar: say("Calendar"),
    contacts: say("Contacts"),
    files: say("Drive"),
    mail: "Gmail",
  },
  Microsoft: {
    calendar: say("Calendar"),
    contacts: say("Contacts"),
    files: "OneDrive",
    mail: say("Mail"),
  },
};

/** The Google APIs each one works through, turned on in the person's own project. */
export const GOOGLE_APIS: Record<AccountService, readonly { name: string; url: string }[]> = {
  calendar: [{ name: "Google Calendar API", url: GOOGLE_PAGES.calendarApi }],
  contacts: [{ name: say("Google People API"), url: GOOGLE_PAGES.peopleApi }],
  files: [
    { name: "Google Drive API", url: GOOGLE_PAGES.driveApi },
    { name: say("Google Sheets API"), url: GOOGLE_PAGES.sheetsApi },
    { name: say("Google Docs API"), url: GOOGLE_PAGES.docsApi },
  ],
  mail: [{ name: "Gmail API", url: GOOGLE_PAGES.gmailApi }],
};

/** The page that turns on the API a sign-in or a read was missing, or null for any other error. */
export function googleApiPage(service: AccountService, message: string | null | undefined) {
  if (!message) return null;
  const own = GOOGLE_APIS[service][0];
  if (gmailApiOff(message)) return own;
  const off = calendarApiDisabled(message) ?? contactsApiDisabled(message);
  if (!off) return null;
  return { name: own.name, url: /https?:\/\//.test(message) ? off.enableUrl : own.url };
}

/** What an account doesn't let PM do yet: "Contacts, and changes in Calendar and Drive". */
export function leftWords(company: SignInCompany, left: AccountLeft["left"]): string {
  const names = (linked: boolean) =>
    left.filter((l) => l.linked === linked).map((l) => SERVICE_NAMES[company][l.service]);
  const missing = names(false);
  const read = names(true);
  if (read.length === 0) return listed(missing);
  return missing.length === 0
    ? say("changes in {read}", { read: listed(read) })
    : say("{missing}, and changes in {read}", { missing: listed(missing), read: listed(read) });
}

/** What came of it, a sentence for each thing that isn't simply on. */
export function outcomeWords(
  company: SignInCompany,
  { services }: Pick<LinkedEverything, "services">,
): { on: string; rest: { service: AccountService; text: string }[] } {
  const name = (s: AccountService) => SERVICE_NAMES[company][s];
  const on = services.filter((s) => s.came === "on").map((s) => name(s.service));
  return {
    on: on.length > 0 ? listed(on) : "",
    rest: services
      .filter((s) => s.came !== "on")
      .map(({ service, came, says }) => ({
        service,
        text:
          came === "reads"
            ? say(
                "{service} is linked, and PM only reads it: {company}’s box for changes was left empty.",
                { service: name(service), company },
              )
            : came === "held"
              ? say(
                  "{service} is linked. Sending your changes is paused, because some from before still wait: look at them there, then turn it on.",
                  { service: name(service) },
                )
              : say("{service} isn’t linked. {x}", {
                  service: name(service),
                  x: says ?? "",
                }).trim(),
      })),
  };
}
