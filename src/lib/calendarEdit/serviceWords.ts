// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which service a calendar is at, in the words the calendar shows (#1490). Editing is one feature
// with one set of sentences, written for Google Calendar; for an Outlook event the same sentence
// names Outlook. The backend rewords its own the same way (`service.rs`, `in_outlook`).

/** Rewords a sentence for the service it is about. */
export type Say = (sentence: string) => string;

const asIs: Say = (sentence) => sentence;

/** `text` with Google's name as Outlook's. */
const named = (text: string) =>
  text
    .replace(/, as Google Calendar does\b/g, "")
    .replace(/Connectors › Google Calendar/g, "Connectors › Outlook Calendar")
    .replace(
      /Your (reply, )?notifications, colour and busy or free/g,
      (_, reply?: string) => `Your ${reply ?? ""}notifications and busy or free`,
    )
    .replace(/Google needs you to sign in/g, "Microsoft needs you to sign in")
    .replace(/Google Calendar/g, "Outlook")
    .replace(/Google/g, "Outlook");

/** A sentence written for Google Calendar, as it reads about Outlook. What stands in “ ” is the
 *  user's own (an event's title, a calendar's name) and is never touched. */
export const inOutlook: Say = (sentence) =>
  sentence
    .split(/(“[^”]*”)/)
    .map((part, i) => (i % 2 === 1 ? part : named(part)))
    .join("");

/** Whether PM's id of an event, a calendar or an account is an Outlook account's: each begins with
 *  its account's (`outlook_calendar::account_id`). */
export const isOutlook = (id: string | null | undefined): boolean =>
  id?.startsWith("outlook:") ?? false;

/** How to word a sentence about the event, calendar or account `id`. */
export const sayFor = (id: string | null | undefined): Say => (isOutlook(id) ? inOutlook : asIs);

/** Whether PM can change the calendars of `provider` at all: an account signed in to, whose
 *  service takes changes. */
export const isEditableProvider = (provider: string | null | undefined): boolean =>
  provider === "google" || provider === "microsoft";
