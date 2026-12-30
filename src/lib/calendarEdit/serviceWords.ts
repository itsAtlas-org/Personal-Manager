// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which service a calendar is at, in the words the calendar shows (#1490, #1491). Editing is one
// feature with one set of sentences, written for Google Calendar; for an Outlook or iCloud event the
// same sentence names that service. The backend rewords its own the same way (`service.rs`).

/** Rewords a sentence for the service it is about. */
export type Say = (sentence: string) => string;

const asIs: Say = (sentence) => sentence;

/** What a service is called, where it stands in Settings › Connectors, and what it asks for when PM
 *  can no longer sign in. */
interface Names {
  name: string;
  connector: string;
  signIn: string;
}

/** Google's name as the service's. What stands in “ ” is the user's own (an event's title, a
 *  calendar's name) and is never touched. */
const inWordsOf =
  ({ name, connector, signIn }: Names): Say =>
  (sentence) =>
    sentence
      .split(/(“[^”]*”)/)
      .map((part, i) =>
        i % 2 === 1
          ? part
          : part
              .replace(/, as Google Calendar does\b/g, "")
              .replace(/Connectors › Google Calendar/g, `Connectors › ${connector}`)
              .replace(
                /Your (reply, )?notifications, colour and busy or free/g,
                (_, reply?: string) => `Your ${reply ?? ""}notifications and busy or free`,
              )
              .replace(/Google needs you to sign in again/g, signIn)
              .replace(/Google Calendar/g, name)
              .replace(/Google/g, name),
      )
      .join("");

/** A sentence written for Google Calendar, as it reads about Outlook. */
export const inOutlook = inWordsOf({
  name: "Outlook",
  connector: "Outlook Calendar",
  signIn: "Microsoft needs you to sign in again",
});

/** And as it reads about iCloud. */
export const inIcloud = inWordsOf({
  name: "iCloud",
  connector: "Apple (iCloud)",
  signIn: "Apple needs a new app-specific password",
});

/** Whether PM's id of an event, a calendar or an account is an Outlook account's: each begins with
 *  its account's (`outlook_calendar::account_id`). */
export const isOutlook = (id: string | null | undefined): boolean =>
  id?.startsWith("outlook:") ?? false;

/** The same for an Apple Account (`icloud_accounts::CALENDAR_ID_PREFIX`). */
export const isIcloud = (id: string | null | undefined): boolean =>
  id?.startsWith("icloudcal:") ?? false;

/** How to word a sentence about the event, calendar or account `id`. */
export const sayFor = (id: string | null | undefined): Say =>
  isOutlook(id) ? inOutlook : isIcloud(id) ? inIcloud : asIs;

/** Whether PM can change the calendars of `provider` at all: an account signed in to, whose
 *  service takes changes. */
export const isEditableProvider = (provider: string | null | undefined): boolean =>
  provider === "google" || provider === "microsoft" || provider === "icloud";
