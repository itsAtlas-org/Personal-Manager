// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { GoogleUse } from "./types";
import { say, sayCount, sayList } from "../kit/lib/words";

/** Google's own page for removing an app's access to an account (named by its native-app OAuth
 *  guide). Where a disconnect that kept PM's access sends you to finish the job by hand. */
export const GOOGLE_PERMISSIONS_URL = "https://myaccount.google.com/permissions";

/** One Google disconnect's outcome: which service left which account, and what kept PM's access. */
export interface GoogleGrantOutcome {
  service: "calendar" | "drive" | "contacts" | "mail" | "health" | "live";
  email: string;
  keptFor: GoogleUse[];
  /** A Calendar disconnect of an account whose editing was granted: the access Google keeps includes
   *  permission to change its events, which the note must say. */
  calendarWrite?: boolean;
  /** The kept access includes permission to change the account's contacts, given when sending
   *  changes to Google was turned on (the grant outlives that choice, whichever service left). */
  contactsWrite?: boolean;
}

const USE_NAME: Record<GoogleUse, string> = {
  calendar: "Google Calendar",
  drive: "Google Drive",
  backup: say("backups"),
  contacts: "Google Contacts",
  mail: "Gmail",
  live: say("searching Google Drive live"),
  health: "Google Health",
};

/** "a", "a and b", "a, b and c". */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return sayList(names);
}

/**
 * The line shown after a Google disconnect that kept PM's access alive, or `null` when nothing kept
 * it (the disconnect revoked it). Google revokes an app's access to the whole account, not one
 * service's share of it, so while another PM feature still signs in as the account PM leaves the
 * access in place and says so — otherwise the disconnect would read as not having worked. Ends where
 * the caller appends the link to {@link GOOGLE_PERMISSIONS_URL}.
 *
 * Backups are named differently on purpose: turning them off never revokes (a re-granted `drive.file`
 * couldn't manage the backups the old grant made, #600), so "disconnect that too" would be untrue.
 */
export function googleGrantNote(outcome: GoogleGrantOutcome): string | null {
  const { service, email, keptFor, calendarWrite, contactsWrite } = outcome;
  if (keptFor.length === 0) return null;
  // Google keeps the whole grant, so a write permission outlives the disconnect of the service that
  // asked for it: calendar events (Calendar's disconnect says so) and contacts (any disconnect).
  const kept: string[] = [];
  if (service === "calendar" && calendarWrite) {
    kept.push(
      say("the permission to change its calendar events you gave when you turned on editing"),
    );
  }
  if (contactsWrite) {
    kept.push(say("the permission to change its contacts you gave when you turned on sending"));
  }
  const including = kept.length > 0 ? say(", including {join}", { join: sayList(kept) }) : "";
  const lead = say(
    "Disconnected {email} from {service}. PM still uses this account for {joinNames}, so Google keeps PM's access to it{including}.",
    {
      email,
      service: USE_NAME[service],
      joinNames: joinNames(keptFor.map((u) => USE_NAME[u])),
      including,
    },
  );
  const others = keptFor.filter((u) => u !== "backup").map((u) => USE_NAME[u]);
  if (!keptFor.includes("backup")) {
    return sayCount(
      others.length,
      "{lead} To remove PM's access completely, disconnect that too, or remove PM at",
      "{lead} To remove PM's access completely, disconnect those too, or remove PM at",
      { lead },
    );
  }
  const disconnectOthers =
    others.length > 0 ? `${say("disconnect {others} and", { others: joinNames(others) })} ` : "";
  return say(
    "{lead} Turning off backups keeps that access too, so PM can still tidy the backups it already made. To remove it completely, {disconnectOthers}remove PM at",
    { lead, disconnectOthers },
  );
}
