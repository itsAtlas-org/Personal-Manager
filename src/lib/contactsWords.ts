// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the contacts screens say for Google, iCloud and Outlook (spec 9.1 and 9.4), as pure functions so the
// Settings card, the record and the People tab say the same thing in the same words, and so each
// sentence can be tested without drawing a screen. Nothing here reads a store or the clock: callers
// pass in what the backend told them.
//
// Contact values (a person's name, the two sides of a conflict) pass through as text only. They are
// never logged and never put in an error: the screens render them as React text.

import { formatClockIso, formatDateFull } from "./format";
import { contactsApiDisabled } from "./contactsApiDisabled";
import {
  canSendTo,
  contactsBookName,
  providerCompany,
  providerName,
  providerNames,
} from "./contactsProvider";
import { formatPartial } from "./partialDate";
import type {
  ContactChange,
  ContactConflict,
  ContactsAccount,
  ContactsSending,
  ContactsSyncStatus,
  ContactsWaitingChanges,
  PersonSource,
} from "./types";
import { say, sayAs, sayQuoted, sayCommas, sayCount, sayList } from "../kit/lib/words";

/** "1 change to check" or "3 changes to check". */
export const changesWords = (n: number) =>
  sayCount(n, "{n} change to check", "{n} changes to check");

/** What a shut connector row says when contacts wait on the person. */
export const contactsWaiting = (
  accounts: ContactsAccount[],
  statuses: ContactsSyncStatus[],
): (string | null)[] => [
  accounts.some((a) => a.sending === "needs_consent" && a.paused_since === null)
    ? say("Sending contact changes needs your permission again")
    : null,
  statuses.some((s) => s.changes_to_check > 0)
    ? say("Contact changes are waiting for you to check")
    : null,
];

/** The heading over the list, on the People tab and the record: "Changes to check (2)". */
export const changesHeading = (n: number) => say("Changes to check ({n})", { n });

// --- Settings > Connectors > Google > Contacts (9.4) ---------------------------------------------

export const MODE_WORDS = {
  once: {
    label: say("Copy once"),
    detail: say(
      "PM copies your Google contacts now and then lets go of the sign-in. Nothing in PM changes Google. Contact photos and a few rare fields stay in Google.",
    ),
  },
  live: {
    label: say("Keep in sync"),
    detail: say(
      "PM checks Google every 15 minutes while it's open, and when you open People or come back to the window.",
    ),
  },
} as const;

/** The same two for the page itself; their full words are behind the ? beside the choice. */
export const MODE_SHORT = {
  once: say("One copy now. Later changes stay apart."),
  live: say("PM keeps checking for changes."),
} as const;

/** Under "Keep in sync" on an account that was copied once. PM let go of that sign-in after the
 *  copy, so choosing it opens the provider's sign-in in the browser: said before the click, since a radio
 *  that opens a browser page by itself is a surprise. */
export const signsInAgainWords = (provider: string) =>
  say("Opens {provider} to sign in again.", { provider: providerCompany(provider) });

export const CONTACTS_BLURB = say(
  "Copy your Google contacts into People once, or keep them in sync. PM keeps its own copy, so you can stop syncing at any time and keep everyone. PM only sends your changes to Google after you turn on “Send my PM changes to Google”.",
);

/** Beside the sending switch, always showing. */
export const CONSENT_NOTE = say(
  "Google will ask to let PM see, edit, download and permanently delete your contacts. PM sends names and nicknames, phone numbers, emails, addresses, websites and social handles, companies, job titles and schools, birthdays and other dates, relatives, labels, stars, notes and custom fields. Relation to you, where you met, where they are now, how often to be in touch, map pins, your timeline, projects, and which day to mark a 29 February birthday never leave PM. PM only deletes a contact when you tick “Also delete them from Google Contacts”, and only deletes a Google label when you delete that label in PM or merge it with another.",
);

/** The same for an Apple account. Its note also says what iCloud has no box for: those are never
 *  written there as something else. */
export const APPLE_CONSENT_NOTE = say(
  "PM sends names and nicknames, phone numbers, emails, addresses, websites and social handles, companies and job titles, birthdays and other dates, relatives, notes and, while you keep lists in sync, labels. iCloud has no box for stars, schools, former names or custom fields, so those stay in PM, as do a second company or nickname, a job that has ended, when a job began, and a date with no day. Relation to you, where you met, where they are now, how often to be in touch, map pins, your timeline, projects, and which day to mark a 29 February birthday never leave PM. PM only deletes a contact when you tick “Also delete them from iCloud Contacts”, and only deletes an iCloud list when you delete that label in PM or merge it with another.",
);

/** The note beside the sending switch, for a provider. */
export const consentNote = (provider: string) =>
  provider === "icloud" ? APPLE_CONSENT_NOTE : CONSENT_NOTE;

/** What it says in short, always showing beside the switch: what goes, what never does, what is deleted. */
export const consentShort = (provider: string) =>
  say(
    "PM sends what you add or change. How you know someone, your timeline and your projects never leave PM. It deletes a contact in {provider} only when you tick the box for it.",
    { provider: providerName(provider) },
  );

/** What Google will ask when the switch is turned on. */
export const GOOGLE_WILL_ASK = say(
  "Google will ask to let PM see, edit, download and permanently delete your contacts.",
);

/** The sending switch's name. */
export const sendSwitchWords = (provider: string) =>
  say("Send my PM changes to {provider}", { provider: providerName(provider) });

/** What Apple's switch asks when nothing waits. Google's own consent screen is its question; Apple
 *  asks nothing, so PM does, the first time. */
export const turnOnSendingWords = (acct: string) =>
  say(
    "From now on PM sends what you change in PM to iCloud Contacts for {acct}. Nothing is waiting to go.",
    { acct },
  );

export const RECONNECT_TURNED_SENDING_OFF = say(
  "Connecting again gave PM reading only, so sending your changes to Google is off. Turn it on again to send them.",
);

/** `one`: they have another contact on that account, which the tick leaves alone. */
export const deleteTickWords = (provider: string, one = false) =>
  one
    ? say("Also delete this contact from {provider}", { provider: contactsBookName(provider) })
    : say("Also delete them from {provider}", { provider: contactsBookName(provider) });

/** Under the delete tick: what the provider does with a contact once it is deleted there. */
export const deletedThereWords = (provider: string) =>
  provider === "icloud"
    ? say("iCloud has no Trash for contacts.")
    : say("Google keeps a deleted contact in its own Trash for 30 days.");

/** What each sending state reads as next to the switch. */
export const SENDING_WORDS: Record<ContactsSending, string> = {
  off: say("Off"),
  on: say("On"),
  paused: say("Paused"),
  needs_consent: say("Needs Google's permission again"),
};

// --- The same sentences for an Apple account ---------------------------------------------------------

const APPLE_MODE_WORDS = {
  once: {
    label: MODE_WORDS.once.label,
    detail: say(
      "PM copies your iCloud contacts now and then deletes its copy of the password, unless your iCloud calendars or mail use it. Nothing in PM changes iCloud. Contact photos and a few rare fields stay in iCloud.",
    ),
  },
  live: {
    label: MODE_WORDS.live.label,
    detail: say(
      "PM checks iCloud every 15 minutes while it's open, and when you open People or come back to the window.",
    ),
  },
} as const;

// --- And for an Outlook account, which PM only reads ------------------------------------------------

const OUTLOOK_MODE_WORDS = {
  once: {
    label: MODE_WORDS.once.label,
    detail: say(
      "PM copies your Outlook contacts now and then lets go of the sign-in. Nothing in PM changes Outlook. Contact photos and a few rare fields stay in Outlook.",
    ),
  },
  live: {
    label: MODE_WORDS.live.label,
    detail: say(
      "PM checks Outlook every 15 minutes while it's open, and when you open People or come back to the window. What you change in PM stays in PM.",
    ),
  },
} as const;

export const OUTLOOK_BLURB = say(
  "Copy your Outlook contacts into People once, or keep them in sync. PM keeps its own copy, so you can stop syncing at any time and keep everyone. PM only reads Outlook, so nothing you do in PM changes your contacts there.",
);

/** The two modes' words for a provider. */
export const modeWords = (provider: string) =>
  provider === "icloud"
    ? APPLE_MODE_WORDS
    : provider === "microsoft"
      ? OUTLOOK_MODE_WORDS
      : MODE_WORDS;

/** Under "Keep in sync" on an Apple account that was copied once: PM deleted the password. */
export const APPLE_LIVE_NEEDS_PASSWORD = say("Needs an app-specific password again.");

export const APPLE_BLURB = say(
  "Show your iCloud calendars and your iCloud Mail in PM, and copy your iCloud contacts into People once or keep them in sync. PM keeps its own copy of your contacts, so you can stop syncing at any time and keep everyone. PM changes your iCloud calendars only after you turn on editing, and moves mail only when you file it. PM only sends your contact changes to iCloud after you turn on “Send my PM changes to iCloud”.",
);

export const APPLE_UNLINK_CONFIRM = say(
  "PM stops syncing with iCloud and deletes its copy of the app-specific password. Your people stay in PM, linked to their iCloud contacts in case you link this account again.",
);

/** What Unlink says for an account with what it has: its calendars go with it. */
export const appleUnlinkConfirm = (a?: { contacts: boolean; calendar: boolean; mail: boolean }) => {
  if (!a?.calendar && !a?.mail) return APPLE_UNLINK_CONFIRM;
  const goes = !a.mail
    ? say("calendars and their events")
    : a.calendar
      ? say("calendars, their events and its mail")
      : say("mail");
  return a.contacts
    ? `${APPLE_UNLINK_CONFIRM} ${
        a.calendar
          ? say("Its {goes} leave PM; nothing changes in iCloud.", { goes })
          : say("Its mail leaves PM; nothing changes in iCloud.")
      }`
    : say(
        "PM removes this account’s {goes}, and deletes its copy of the app-specific password. Nothing changes in iCloud.",
        { goes },
      );
};

const DELETE_AT_APPLE = say(
  "Delete “PM” at account.apple.com → Sign-In and Security → App-Specific Passwords so it stops working.",
);

/** What PM still uses an Apple account's password for, once one of its three parts has gone. */
export const applePartsWords = (parts: {
  contacts?: boolean;
  calendar?: boolean;
  mail?: boolean;
}) =>
  andList([
    parts.calendar ? "calendars" : "",
    parts.mail ? "mail" : "",
    parts.contacts ? "contacts" : "",
  ]);

const andList = (words: string[]) => {
  const some = words.filter(Boolean);
  return some.length < 2 ? some.join("") : sayList(some);
};

/** What becomes of the password when a part goes: kept for the `others`, or deleted. */
const passwordAfter = (others: string) =>
  others
    ? say("PM keeps the app-specific password for your {others}.", { others })
    : say("PM deletes its copy of the app-specific password. {deleteatapple}", {
        deleteatapple: DELETE_AT_APPLE,
      });

/** What Remove calendars asks. `others`: what else of the Apple ID uses the password. */
export const appleRemoveCalendarsWords = (appleId: string, others: string) =>
  say(
    "PM removes {appleId}’s iCloud calendars and their events from PM. Nothing changes in iCloud. {others}",
    { appleId, others: passwordAfter(others) },
  );

/** What Remove mail asks. */
export const appleRemoveMailWords = (appleId: string, others: string) =>
  say(
    "PM removes its copy of {appleId}’s mail, and what you wrote and haven’t sent from it. Nothing changes in your mailbox. {others}",
    { appleId, others: passwordAfter(others) },
  );

/** An Apple ID that is an iCloud Mail address itself; any other needs one asked for. The backend
 *  decides (`mail::address_or_ask`), this only says whether to show the field. */
export const isIcloudAddress = (appleId: string) => /@(icloud|me|mac)\.com$/i.test(appleId.trim());

/** Apple can't be told that PM is done with a password, so the user deletes it there. Under the
 *  account it is about. */
export const APPLE_PASSWORD_DELETED = say(
  "PM has deleted its copy of the password. {deleteatapple}",
  { deleteatapple: DELETE_AT_APPLE },
);

/** The same where nothing else says which account it is about. */
export const applePasswordDeletedFor = (appleId: string) =>
  say("PM has deleted its copy of the password for {appleId}. {deleteatapple}", {
    appleId,
    deleteatapple: DELETE_AT_APPLE,
  });

/** The signed-out sentence, on the account and as the People notice (spec 7.2). */
export const signedOutWords = (acct: string, provider = "google") =>
  provider === "icloud"
    ? say(
        "Apple signed PM out of Contacts for {acct}. Reconnect with a new app-specific password to keep syncing. Your people are safe in PM.",
        { acct },
      )
    : say(
        "{provider} signed PM out of Contacts for {acct}. Reconnect to keep syncing. Your people are safe in PM.",
        { provider: providerCompany(provider), acct },
      );

/** The short form the People tab's notice uses (spec 9.1). */
export const signedOutNotice = (acct: string, provider = "google") =>
  say("{provider} signed PM out of Contacts for {acct}. Reconnect.", {
    provider: providerCompany(provider),
    acct,
  });

/** Whether an account needs its sign-in again: the provider signed it out, or a restored store brought
 *  its row without the sign-in. */
export const needsReconnect = (a: ContactsAccount, s?: ContactsSyncStatus) =>
  a.needs_reconnect || s?.signed_out === true;

/** Whether PM is sending for the account right now: signed in, Keep in sync, switch on. The one
 *  question every tick and button that touches Google asks. */
export const isSending = (a: ContactsAccount, s?: ContactsSyncStatus) =>
  a.signed_in &&
  a.mode === "live" &&
  a.sending === "on" &&
  !a.paused_since &&
  !needsReconnect(a, s);

/** The contacts PM could not take, and the lists it could not read, in a sentence of their own;
 *  "" for none. */
function leftOutWords(s: ContactsSyncStatus): string {
  if (s.skipped > 0 && s.skipped_lists > 0) {
    return say("PM couldn't take {contacts} or read {lists}.", {
      contacts: sayCount(s.skipped, "{n} contact", "{n} contacts"),
      lists: sayCount(s.skipped_lists, "{n} list", "{n} lists"),
    });
  }
  if (s.skipped > 0) {
    return sayCount(s.skipped, "PM couldn't take {n} contact.", "PM couldn't take {n} contacts.");
  }
  return s.skipped_lists > 0
    ? sayCount(s.skipped_lists, "PM couldn't read {n} list.", "PM couldn't read {n} lists.")
    : "";
}

/** What has to be turned on before PM sends for an account: nothing (`"open"`), its Sync, its sending,
 *  or both. An account waiting only for Sync sends what waits as soon as that is on again. */
export type SendGate = "open" | "sync" | "sending" | "both";

export function sendGate(a: ContactsAccount | undefined, s?: ContactsSyncStatus): SendGate {
  if (!a) return "sending";
  if (isSending(a, s)) return "open";
  if (!a.paused_since) return "sending";
  return isSending({ ...a, paused_since: null }, s) ? "sync" : "both";
}

/** On a person's record, under a contact kept in sync with a provider PM only reads. */
export const onlyReadWords = (provider: string) =>
  say("PM only reads {provider}, so what you change here stays in PM.", {
    provider: providerName(provider),
  });

/** On a person's record, under a contact that reads as synced, or waits to be sent, while PM sends
 *  nothing to its account (`gate` isn't `"open"`): why, and what to do. */
export function notSendingWords(a: ContactsAccount, gate: SendGate, reconnect: boolean): string {
  if (!canSendTo(a.provider)) return onlyReadWords(a.provider);
  const words = {
    provider: providerName(a.provider),
    email: a.email,
    switch: sendSwitchWords(a.provider),
  };
  // Stopped or copied once: two steps, because keeping it in sync again leaves sending off.
  if (a.mode !== "live") {
    return say(
      "PM isn't sending your changes to {provider}, because it isn't keeping {email} in sync. To send them, keep it in sync again, then turn on “{switch}”, in Settings, under Connectors.",
      words,
    );
  }
  if (reconnect) {
    return say(
      "PM isn't sending your changes to {provider}. Reconnect {email} in Settings, under Connectors.",
      words,
    );
  }
  // Paused: Sync comes first, because the sending switch waits for it.
  if (gate === "sync") {
    return say(
      "PM isn't sending your changes to {provider}. To send them, turn Sync on for {email} in Settings, under Connectors.",
      words,
    );
  }
  if (a.sending === "needs_consent") {
    return gate === "both"
      ? say(
          "PM isn't sending your changes to {provider}: it needs Google's permission again. To send them, turn Sync on for {email}, then choose “Ask Google again…” in Settings, under Connectors.",
          words,
        )
      : say(
          "PM isn't sending your changes to {provider}: it needs Google's permission again. Choose “Ask Google again…” in Settings, under Connectors.",
          words,
        );
  }
  return gate === "both"
    ? say(
        "PM isn't sending your changes to {provider}. To send them, turn Sync on for {email}, then turn on “{switch}” in Settings, under Connectors.",
        words,
      )
    : say(
        "PM isn't sending your changes to {provider}. To send them, turn on “{switch}” for {email} in Settings, under Connectors.",
        words,
      );
}

/** The start of "Turn … on to add back": what an account that isn't sending is waiting for. */
export const turnOnWords = (gate: SendGate) =>
  gate === "sync"
    ? say("Turn Sync on")
    : gate === "both"
      ? say("Turn Sync and sending on")
      : say("Turn on sending");

/** Why the last pass stopped or a send failed, in the backend's fixed words. The one sentence not
 *  said this way is the People API being off: in Settings its own block shows it with its link. */
const whyWords = (s?: ContactsSyncStatus): string | null =>
  s?.error && contactsApiDisabled(s.error) === null ? s.error : null;

const slowDownWords = (provider: string) =>
  say("{provider} asked PM to slow down. PM tries again soon.", {
    provider: providerCompany(provider),
  });

const API_OFF_ON_RECORD = say(
  "Google's People API isn't turned on for your Google Cloud project. To turn it on, see Contacts in Settings, under Connectors.",
);

/** On a person's record, under a contact with a change waiting while PM is sending to its account:
 *  what the account says of its last try, or `null` when it has nothing to say. */
export function stillWaitingWords(provider: string, s?: ContactsSyncStatus): string | null {
  // A record has no block for the API being off, so it says where that block is.
  if (contactsApiDisabled(s?.error)) return API_OFF_ON_RECORD;
  const why = whyWords(s);
  if (why) return why;
  // Backing off with no sentence is a throttle.
  return s?.backing_off && !s.error ? slowDownWords(provider) : null;
}

/**
 * The account's status line, never folded. `null` when there is nothing to say yet (a link with no
 * sign-in and nothing copied). The clock is `formatClock`'s, so 12-hour or 24-hour follows the
 * machine, and a date is DD-MM-YYYY.
 */
export function statusLine(a: ContactsAccount, s?: ContactsSyncStatus): string | null {
  if (needsReconnect(a, s)) return signedOutWords(a.email, a.provider);
  if (a.mode === null) return null;
  if (a.paused_since) return pausedWords(a.paused_since);
  const at = s?.last_synced_at ?? null;
  // What the sync left out is said beside the date: a copy that dropped contacts must not read as
  // whole, and a Copy once has no sign-in left to try them again with ("Copy again").
  const out = s ? leftOutWords(s) : "";
  const left = out && `. ${out}`;
  const why = whyWords(s);
  if (a.mode === "once") {
    // A date and a reason together: an earlier copy stands, and copying again has stopped.
    const copied = at
      ? say("Copied on {at}{left}", { at: formatDateFull(at), left })
      : say("Not copied yet");
    return why ? `${copied}${copied.endsWith(".") ? "" : "."} ${why}` : copied;
  }
  if (s?.offline)
    return at ? say("Offline, last synced {at}", { at: formatClockIso(at) }) : say("Offline");
  if (s?.syncing) return say("Syncing…");
  if (s?.backing_off) return why ?? slowDownWords(a.provider);
  // A failed send is still said once the wait is over, after the date of the read that worked.
  const synced = at
    ? say("Synced {at}{left}", { at: formatClockIso(at), left })
    : say("Not synced yet");
  return why ? `${synced}${synced.endsWith(".") ? "" : "."} ${why}` : synced;
}

/** The sentence that says an account "isn't syncing": links kept with no sign-in. */
export const notSyncingWords = (a: ContactsAccount) =>
  sayCount(
    a.links,
    "{n} person stays linked to their {provider} contact, and PM isn't syncing them.",
    "{n} people stay linked to their {provider} contacts, and PM isn't syncing them.",
    { provider: providerName(a.provider) },
  );

/**
 * Turning sending on with changes waiting asks first (E21, I-16): the account and the counts. The
 * people clause is spec 9.4's; the delete clause shows only when some wait; labels renamed or
 * deleted in PM are not people or contacts, so they are said apart, and so are the lists that would
 * be made at Apple. `null` when nothing waits.
 */
export function waitingWords(
  acct: string,
  w: ContactsWaitingChanges,
  provider = "google",
): string | null {
  const place = providerName(provider);
  const lists = sayCount(w.lists_new, "{n} new list in {place}", "{n} new lists in {place}", {
    place,
  });
  const listsSaid = w.lists_new > 0 ? ` ${say("PM will also make {lists}.", { lists })}` : "";
  if (w.changes === 0 && w.deletes === 0 && w.labels_renamed === 0 && w.labels_deleted === 0) {
    return w.lists_new > 0
      ? say("PM will make {lists} for {acct}. Send them now?", { lists, acct })
      : null;
  }
  const labels: string[] = [];
  if (w.labels_renamed > 0) {
    labels.push(sayCount(w.labels_renamed, "{n} label renamed", "{n} labels renamed"));
  }
  if (w.labels_deleted > 0) {
    labels.push(sayCount(w.labels_deleted, "{n} label deleted", "{n} labels deleted"));
  }
  const labelsSaid =
    labels.length > 0
      ? say("Labels waiting to change in {place}: {join}.", { place, join: sayList(labels) })
      : "";
  if (w.changes === 0 && w.deletes === 0) {
    return say("{join} in PM, not sent to {acct} yet.{listsSaid} Send them now?", {
      join: sayList(labels),
      acct,
      listsSaid,
    });
  }
  const contacts = sayCount(
    w.deletes,
    "{n} contact you asked PM to delete from {place}",
    "{n} contacts you asked PM to delete from {place}",
    { place },
  );
  // Only deletes wait (a count of people is separate from them): no "0 people have changes".
  if (w.changes === 0) {
    return sayCount(
      w.deletes,
      "{contacts} hasn't been sent to {acct} yet.{x}{listsSaid} Send them now?",
      "{contacts} haven't been sent to {acct} yet.{x}{listsSaid} Send them now?",
      { contacts, acct, x: labelsSaid ? ` ${labelsSaid}` : "", listsSaid },
    );
  }
  const people =
    w.changes === 1
      ? say("1 person has changes PM hasn't sent to {acct} yet.", { acct })
      : say("{changes} people have changes PM hasn't sent to {acct} yet.", {
          changes: w.changes,
          acct,
        });
  const deletes =
    w.deletes > 0
      ? sayCount(
          w.deletes,
          "You also asked PM to delete {n} contact from {place}.",
          "You also asked PM to delete {n} contacts from {place}.",
          { place },
        )
      : "";
  return `${[people, deletes, labelsSaid].filter(Boolean).join(" ")}${listsSaid} ${say("Send them now?")}`;
}

// --- Sync: On / Paused, the Lists choice and Remove… -------------------------------------------------

export const SYNC_WORDS = { on: say("On"), paused: say("Paused") } as const;

export const pausedWords = (since: string) =>
  say("Paused since {since}. Nothing is read or sent. Your people stay in PM.", {
    since: formatDateFull(since),
  });

/** Beside the sending switch of a paused account, which can't be changed until Sync is on. */
export const SENDING_WAITS = say("Nothing is sent while Sync is paused.");

/** Added to the "send them now?" question, by what is being turned on: Sync after a pause, or Keep
 *  lists in sync. */
export const NOT_NOW_WORDS = {
  sync: say("“Not now” turns Sync back on and leaves sending Paused."),
  lists: say("“Not now” keeps your lists in sync and leaves sending Paused."),
} as const;

/** Which side is which: "lists" are the account's, "labels" are PM's. (Google calls theirs labels
 *  too, and Outlook has categories.) */
export const listsIntro = (provider: string) =>
  provider === "icloud"
    ? say("Your iCloud Contacts lists and your PM labels.")
    : provider === "microsoft"
      ? say("Your Outlook categories and your PM labels.")
      : say("Your Google Contacts lists (Google calls them labels) and your PM labels.");

/** What the choice is about, above it. */
export const listsTitle = (provider: string) =>
  provider === "microsoft" ? say("Categories") : say("Lists");

const OUTLOOK_LISTS_WORDS = {
  keep: {
    label: say("Bring categories in as labels"),
    detail: say(
      "Each category on your Outlook contacts shows up as a label in PM, and putting it on or taking it off a contact there follows. What you do to a label in PM stays in PM.",
    ),
  },
  once: {
    label: say("Copy the categories once"),
    detail: say("PM brings your Outlook categories in as labels, then the two stay apart."),
  },
  off: {
    label: say("Leave categories alone"),
    detail: say("PM doesn't read your Outlook categories. Labels you already have in PM stay."),
  },
} as const;

/** The three choices on a Keep in sync account. */
export const listsWords = (provider: string) => {
  if (provider === "microsoft") return OUTLOOK_LISTS_WORDS;
  const name = providerName(provider);
  return {
    keep: {
      label: say("Keep lists in sync"),
      detail: say(
        "Your {name} lists show up as labels in PM, and changes to them there follow. While PM is sending, your labels go to {name} too. A label under another has its whole path as its name there, like Friends/Hiking.",
        { name },
      ),
    },
    once: {
      label: say("Copy the lists once"),
      detail: say("PM brings your {name} lists in as labels, then lists and labels stay apart.", {
        name,
      }),
    },
    off: {
      label: say("Leave lists alone"),
      detail: say(
        "PM doesn't read your {name} lists or change them. Labels you already have in PM stay.",
        { name },
      ),
    },
  } as const;
};

/** The list choices for the page itself; their full words are behind the ? beside them. */
const LISTS_SHORT = {
  live: {
    keep: say("Your lists are labels in PM and stay up to date."),
    once: say("Your lists become labels now, then stay apart."),
    off: say("PM doesn’t read or change them."),
  },
  once: {
    keep: say("Each list becomes a label in PM."),
    off: say("Only the contacts are copied."),
  },
} as const;

const CATEGORIES_SHORT = {
  live: {
    keep: say("Your categories are labels in PM and stay up to date."),
    once: say("Your categories become labels now, then stay apart."),
    off: say("PM doesn’t read them."),
  },
  once: {
    keep: say("Each category becomes a label in PM."),
    off: say("Only the contacts are copied."),
  },
} as const;

export const listsShort = (provider: string) =>
  provider === "microsoft" ? CATEGORIES_SHORT : LISTS_SHORT;

/** Beside "Keep lists in sync" while changes are being sent. */
export const listsSentWords = (provider: string) =>
  say("While PM is sending, your labels go to {provider} too.", {
    provider: providerName(provider),
  });

/** The two choices on a Copy once contacts account. */
const COPY_LISTS_WORDS = {
  keep: {
    label: say("Copy the lists with the contacts"),
    detail: say("Each list comes in as a label in PM when PM copies your contacts."),
  },
  off: {
    label: say("Leave lists alone"),
    detail: say("PM copies your contacts without their lists."),
  },
} as const;

const COPY_CATEGORIES_WORDS = {
  keep: {
    label: say("Copy the categories with the contacts"),
    detail: say("Each category comes in as a label in PM when PM copies your contacts."),
  },
  off: {
    label: OUTLOOK_LISTS_WORDS.off.label,
    detail: say("PM copies your contacts without their categories."),
  },
} as const;

export const copyListsWords = (provider: string) =>
  provider === "microsoft" ? COPY_CATEGORIES_WORDS : COPY_LISTS_WORDS;

/** Under "Copy the lists once": when it was done, or that it is still owed. `copied` is a civil day,
 *  read at midday so no time zone moves it. */
export const listsCopiedWords = (copied: string | null, paused: boolean, provider = "google") =>
  copied
    ? say("{provider} copied on {formatDateFull}", {
        provider: listsTitle(provider),
        formatDateFull: formatDateFull(`${copied}T12:00:00`),
      })
    : paused
      ? say("PM copies them when Sync is on.")
      : say("Not copied yet.");

export const removeTitle = (email: string) => say("Remove {email} from People?", { email });

/** What both choices of Remove… do. `holdsSignIn` is false for an account PM holds no sign-in for. */
export function removeIntro(
  provider: string,
  email: string,
  holdsSignIn: boolean,
  /** What else of an Apple account keeps its password: "calendars", "mail" or both. */
  passwordKeptFor = "",
): string {
  const keeps = say(
    "Your people stay in PM with everything PM holds on them, and {provider} keeps its copy, photos included.",
    { provider: providerName(provider) },
  );
  if (!holdsSignIn) return keeps;
  const signIn =
    provider === "microsoft"
      ? say("Microsoft keeps PM on its list of apps you allowed until you remove it there.")
      : provider !== "icloud"
        ? say("Google's permission is revoked if nothing else in PM uses it.")
        : passwordKeptFor
          ? passwordKeptFor === "mail"
            ? say(
                "PM keeps the app-specific password, because your iCloud {passwordKeptFor} uses it.",
                { passwordKeptFor },
              )
            : say(
                "PM keeps the app-specific password, because your iCloud {passwordKeptFor} use it.",
                { passwordKeptFor },
              )
          : say(
              "PM deletes its copy of the app-specific password; delete it at account.apple.com too.",
            );
  return say("PM stops syncing {email} and lets go of its sign-in. {signIn} {keeps}", {
    email,
    signIn,
    keeps,
  });
}

export const REMOVE_KEEP = {
  label: say("Keep each person’s link"),
  detail: say(
    "The account stays in this list as “Not syncing”. Linking it again matches everyone, and nobody comes in twice.",
  ),
};

/** `only`: the account isn't syncing, so there is no other choice for this one to add to. */
export const removeForget = (only = false) => ({
  label: only ? say("Forget the links") : say("Forget the links too"),
  detail: say(
    "The account leaves this list. If you link it again, every contact comes in as a new person, including people you deleted in PM. A delete still waiting is dropped.",
  ),
});

// --- The record's Sources rows (7.2, 7.3, 7.5, 9.1) -------------------------------------------------

export type SourceRowKind =
  | "file"
  | "synced"
  | "paused"
  | "copied"
  | "not_syncing"
  | "unsent"
  | "checking"
  | "waiting_delete"
  | "gone"
  | "other";

/** What a source row is, from the link's state and its account's: the record draws one row for
 *  each, with the controls its kind has. */
export function sourceKind(s: PersonSource, a: ContactsAccount | undefined): SourceRowKind {
  if (s.provider === "vcard") return "file";
  if (s.provider !== "google" && s.provider !== "icloud" && s.provider !== "microsoft")
    return "other";
  switch (s.state) {
    case "pending_create":
      // Not sent yet reads "Waiting to send"; sent and not yet seen reads "Checking".
      return s.dirty ? "unsent" : "checking";
    case "pending_delete":
      return "waiting_delete";
    case "gone":
      return "gone";
    case "local_only":
    case "ignored":
      return "not_syncing";
    case "linked":
      break;
    default:
      return "other";
  }
  // A kept link on an account with no mode takes no switch. Copy once forgets its sign-in after the
  // copy (the backend reports it signed out), so "copied" is decided by the mode alone; only a live
  // account needs the sign-in to count as synced.
  if (!a || a.mode === null) return "not_syncing";
  if (a.mode === "once") return "copied";
  if (!a.signed_in) return "not_syncing";
  return a.paused_since ? "paused" : "synced";
}

/** Why a person's switch can't go on: what the account waits for, or that it needs its sign-in again. */
export const cantGoOnWords = (gate: SendGate, acct: string, reconnect = false) =>
  reconnect
    ? say("Reconnect {acct} to switch this on.", { acct })
    : say("{gate} for {acct} to switch this on.", { gate: turnOnWords(gate), acct });

/** What the switch asks before it goes off. `others`: how many more contacts they have on the account
 *  with their own switch on, since each switch is one contact's. */
export function switchOffWords(
  s: Pick<PersonSource, "provider" | "account" | "state" | "dirty">,
  others: number,
  offersDelete: boolean,
): string {
  const place = providerName(s.provider);
  const stops =
    others === 0
      ? say("PM stops sending and receiving changes for them on {account}.", { account: s.account })
      : sayCount(
          others,
          "PM stops sending and receiving changes for this contact on {account}. They have another contact there, and its switch stays on.",
          "PM stops sending and receiving changes for this contact on {account}. They have {n} more there, and their switches stay on.",
          { account: s.account },
        );
  const copy = offersDelete
    ? say("{place} keeps its copy unless you tick the box below.", { place })
    : s.state !== "pending_create"
      ? say("{place} keeps its copy.", { place })
      : s.dirty
        ? say("Nothing has been sent to {place} for them yet.", { place })
        : say("PM hasn't heard whether {place} has them. If it does, it keeps its copy.", {
            place,
          });
  return say("{stops} {copy} You can switch it on again later.", { stops, copy });
}

/** A create PM sent and hasn't heard about. */
export const checkingWords = (provider: string) =>
  say("Checking whether {provider} has it.", { provider: providerName(provider) });

/** The row's sentence. `time` is formatted by the caller's clock rules via {@link formatClockIso}. */
export function sourceWords(s: PersonSource, kind: SourceRowKind): string {
  const acct = s.account;
  const book = contactsBookName(s.provider);
  switch (kind) {
    case "synced":
      return s.synced_at
        ? say("In {book} ({acct}), synced {syncedAt}", {
            book,
            acct,
            syncedAt: formatClockIso(s.synced_at),
          })
        : say("In {book} ({acct})", { book, acct });
    case "paused":
      return say("Paused: in {book} ({acct})", { book, acct });
    case "copied":
      return say("Copied from {book} ({acct}) on {formatDateFull}", {
        book,
        acct,
        formatDateFull: formatDateFull(s.synced_at ?? s.created_at),
      });
    case "not_syncing":
      return s.provider === "google"
        ? say("Not syncing ({acct})", { acct })
        : say("Not syncing with {provider} ({acct})", { provider: providerName(s.provider), acct });
    case "unsent":
      return say("Waiting to send to {provider}.", { provider: providerName(s.provider) });
    case "checking":
      return checkingWords(s.provider);
    case "waiting_delete":
      // Its one open question is whether it may go at all.
      return s.open_conflicts > 0
        ? say("Not deleted in {provider}: waiting for your answer in Changes to check.", {
            provider: providerName(s.provider),
          })
        : say("Waiting to delete in {provider}.", { provider: providerName(s.provider) });
    case "gone":
      return s.synced_at
        ? say("This contact was deleted in {book} on {syncedAt}. PM keeps them until you decide.", {
            book,
            syncedAt: formatDateFull(s.synced_at),
          })
        : say("This contact was deleted in {book}. PM keeps them until you decide.", { book });
    default:
      return say("Linked from another address book");
  }
}

/** "Google didn't keep: birthday, notes". Field words only, never values: the backend's own words
 *  (`given_name`, `former_name`) are turned into plain ones, and a word PM doesn't know reads "field". */
export const didntKeepWords = (provider: string, fields: readonly string[]) =>
  say("{provider} didn't keep: {join}", {
    provider: providerName(provider),
    join: sayCommas(fields.map((f) => (FIELD_WORDS[f] ?? say("Field")).toLowerCase())),
  });

// --- Changes to check (7.3, 7.4, 7.5, 9.1) ---------------------------------------------------------

/** How many open questions a list of changes holds: each conflict is one, every other item one. */
export const changeCount = (items: readonly ContactChange[]) =>
  items.reduce((n, c) => n + (c.kind === "conflicts" ? c.conflicts.length : 1), 0);

const FIELD_WORDS: Record<string, string> = {
  given_name: say("First name"),
  middle_name: say("Middle name"),
  family_name: say("Last name"),
  name_prefix: say("Name prefix"),
  name_suffix: say("Name suffix"),
  birthday: say("Birthday"),
  notes: say("Notes"),
  starred: sayAs("the star itself", "Star"),
  email: say("Email"),
  phone: say("Phone"),
  address: say("Address"),
  web: sayAs("a web address", "Link"),
  work: say("Work"),
  school: say("School"),
  nickname: say("Nickname"),
  former_name: say("Former name"),
  date: say("Date"),
  relation: say("Their relation"),
  to_you: say("Relation to you"),
  custom: say("Custom field"),
  label: say("Label"),
  contact: say("Contact"),
};

/** What one attribute of an item is called in a conflict row: every name `people_google/merge.rs`
 *  `attrs_for` can emit. `value` is the item itself, so it adds nothing after the field's name
 *  ("Phone", not "Phone value"). */
const ATTRIBUTE_WORDS: Record<string, string> = {
  value: "",
  label: say("label"),
  primary: say("is the main one"),
  current: say("is current"),
  from: "start",
  to: "end",
  "parts.title": say("job title"),
  "parts.department": say("department"),
  "parts.field": say("field of study"),
  "parts.po_box": say("PO box"),
  "parts.extended": say("extra address line"),
  "parts.street": say("street"),
  "parts.city": say("city"),
  "parts.region": say("region"),
  "parts.postal_code": say("postal code"),
  "parts.country": say("country"),
};

/** The attribute in words. A name PM doesn't know yet reads as itself with the dots and underscores
 *  taken out, never as a raw key like `parts.title`. */
const attributeWords = (attribute: string) =>
  ATTRIBUTE_WORDS[attribute] ?? attribute.replace(/^parts\./, "").replace(/[._]/g, " ");

/** The attributes that are yes or no flags: Google and PM hand them over as "1" and "0". */
const FLAG_ATTRIBUTES = new Set(["primary", "current"]);

/** The field's name for a conflict row: "Birthday", or "Email label" for one attribute of an item. */
export function fieldWords(c: Pick<ContactConflict, "field" | "attribute">): string {
  const field = FIELD_WORDS[c.field] ?? say("Field");
  const attr = c.attribute ? attributeWords(c.attribute) : "";
  return attr ? `${field} ${attr}` : field;
}

/** One side of a conflict as text. A single field is its text, an item its value (an address is
 *  already one line), the star a word, and a side with nothing is said so. */
export function conflictValue(c: Pick<ContactConflict, "field" | "attribute">, v: unknown): string {
  if (v === null || v === undefined || v === "")
    return c.field === "starred" ? say("not starred") : say("nothing");
  if (c.field === "starred") return say("starred");
  if (typeof v === "string") {
    if (c.attribute && FLAG_ATTRIBUTES.has(c.attribute)) return v === "1" ? say("yes") : say("no");
    if (
      c.field === "birthday" ||
      (c.field === "date" && c.attribute === "value") ||
      c.attribute === "from" ||
      c.attribute === "to"
    ) {
      return formatPartial(v);
    }
    return v;
  }
  if (typeof v === "object") {
    const value = (v as { value?: unknown }).value;
    if (typeof value === "string" && value !== "") {
      return c.field === "date" ? formatPartial(value) : value;
    }
  }
  return say("something else");
}

/** Not a field, but the whole contact: PM has a change for one it can't read any more. Nothing to choose,
 *  only to be read once. */
export const isUnreadable = (c: Pick<ContactConflict, "field">) => c.field === "contact";

/** Values that need no quotes to be told from the sentence round them. */
const PLAIN_VALUES = new Set(["phone", "email", "url"]);

/** One side in a sentence: someone's own words in quotes, so it shows where they end. */
function conflictSide(c: Pick<ContactConflict, "field" | "attribute">, v: unknown): string {
  const said = conflictValue(c, v);
  const raw = v !== null && typeof v === "object" ? (v as { value?: unknown }).value : v;
  return said !== raw || (PLAIN_VALUES.has(c.field) && !c.attribute) ? said : sayQuoted(said);
}

/** "Birthday: in PM 15 April, in Google 16 April". `google` is the provider's side, whichever it is. */
export const conflictLine = (c: ContactConflict, provider = "google") =>
  isUnreadable(c)
    ? say(
        "Their contact in {provider} has changed and PM can't read it any more. What you change here stays in PM until it can.",
        { provider: contactsBookName(provider) },
      )
    : c.unwritable
      ? say(
          "{c}: in PM {c2}, in {provider} {c3}. PM can't write its own to {provider} without losing something there.",
          {
            c: fieldWords(c),
            c2: conflictSide(c, c.pm),
            provider: providerName(provider),
            c3: conflictSide(c, c.google),
          },
        )
      : isFromFile(provider)
        ? say("{c}: in PM {c2}, in the file {c3}", {
            c: fieldWords(c),
            c2: conflictSide(c, c.pm),
            c3: conflictSide(c, c.google),
          })
        : say("{c}: in PM {c2}, in {provider} {c3}", {
            c: fieldWords(c),
            c2: conflictSide(c, c.pm),
            provider: providerName(provider),
            c3: conflictSide(c, c.google),
          });

/** A question about a contact file brought in again (Rust `contacts_sync/from_file.rs`), not about a linked
 *  address book: there is no account, and nothing is sent. */
export const isFromFile = (provider: string) => provider === "vcard";

/** Where the other side of a question comes from, over its rows. */
export const askedByWords = (provider: string, account: string) =>
  isFromFile(provider)
    ? say("From the file you imported")
    : `${contactsBookName(provider)} (${account})`;

/** The button that takes the other side's value. */
export const takeTheirsWords = (provider: string) =>
  isFromFile(provider)
    ? say("Use the file's")
    : say("Use {provider}'s", { provider: providerName(provider) });

/** A stable key for a conflict: its own field, item and attribute. */
export const conflictKey = (c: Pick<ContactConflict, "field" | "item_key" | "attribute">) =>
  `${c.field}|${c.item_key ?? ""}|${c.attribute ?? ""}`;

/** Keep both is for a whole item both sides changed, never one attribute or a single field. */
export const offersKeepBoth = (c: Pick<ContactConflict, "item_key" | "attribute" | "unwritable">) =>
  !c.unwritable &&
  c.item_key !== undefined &&
  c.item_key !== null &&
  (c.attribute === undefined || c.attribute === null);

/** "Keep PM's", with what becomes of PM's value while the account isn't sending: it goes out once a
 *  paused Sync is on again, or it stays in PM. */
export const keepPmWords = (gate: SendGate, unwritable = false) =>
  gate === "open" && !unwritable
    ? say("Keep PM's")
    : gate === "sync" && !unwritable
      ? say("Keep PM's (sends when Sync is on)")
      : say("Keep PM's (in PM only)");

/** A contact PM was asked to delete, which has changed at its provider since: PM asks instead. The person
 *  may still be in PM (switched off, with their contact to go). `unreadable`: into one PM can't read. */
export const deleteChangedWords = (provider: string, unreadable = false) =>
  unreadable
    ? say(
        "You asked for their contact in {provider} to go, but it has changed there since and PM can't read it any more. PM won't delete it. You can delete it there yourself.",
        { provider: contactsBookName(provider) },
      )
    : say(
        "You asked for their contact in {provider} to go, but it has changed there since. PM hasn't deleted it.",
        { provider: contactsBookName(provider) },
      );

/** What keeping it there does to someone PM still has: their link is switched off, not forgotten. In
 *  Trash (which is where the question mostly comes from) they have no switch until they are restored. */
export const keepThereWords = (provider: string, inTrash: boolean) =>
  inTrash
    ? say(
        "If you keep it, PM stops syncing them with {provider}. You can switch them on again from their record once you restore them.",
        { provider: providerName(provider) },
      )
    : say(
        "If you keep it, PM stops syncing them with {provider}. You can switch them on again from their record.",
        { provider: providerName(provider) },
      );

/** Whose contact it is once the person has been deleted from PM for good. */
export const GONE_FROM_PM = say("Someone you deleted from PM");

/** A label deleted in PM, whose iCloud list has changed since. */
export const listDeleteChangedWords = (name: string, provider = "icloud") =>
  say(
    "You deleted the label {name} in PM, but its list in {provider} has changed since. PM hasn't deleted it.",
    { name, provider: contactsBookName(provider) },
  );

/** What keeping that list does. */
export const keepListWords = (provider = "icloud") =>
  say("If you keep it, it comes back in PM as a label, as it is in {provider}.", {
    provider: providerName(provider),
  });

/** A label whose iCloud list PM can't write without losing something of it. */
export const listUnwritableWords = (name: string, provider = "icloud") =>
  say(
    "PM can't change the list {name} in {provider} without losing something of it, so what you do to that label stays in PM.",
    { name, provider: contactsBookName(provider) },
  );

/** Beside "Merge them", where an account has a list for each of the two labels: the spare one is
 *  deleted there too. */
export const mergeDeletesWords = (provider: string, acct: string, gate: SendGate) =>
  provider === "icloud"
    ? gate === "open"
      ? say("“Merge them” also deletes the spare list in {provider} ({acct}).", {
          provider: contactsBookName(provider),
          acct,
        })
      : say(
          "“Merge them” also deletes the spare list in {provider} ({acct}) once PM is sending there; until then it can come back as a label.",
          { provider: contactsBookName(provider), acct },
        )
    : gate === "open"
      ? say("“Merge them” also deletes the spare label in {provider} ({acct}).", {
          provider: contactsBookName(provider),
          acct,
        })
      : say(
          "“Merge them” also deletes the spare label in {provider} ({acct}) once PM is sending there; until then it can come back as a label.",
          { provider: contactsBookName(provider), acct },
        );

export const labelDeletedWords = (name: string, provider = "google") =>
  say("The label {name} was deleted in {provider}", { name, provider: contactsBookName(provider) });

/** A label renamed at its provider to a name another label in PM has. */
export const labelCollidesWords = (label: string, theirName: string, provider: string) =>
  say("{label} is now called {theirName} in {provider}, and PM already has a label {theirName}.", {
    label,
    theirName,
    provider: contactsBookName(provider),
  });

/** What the account's lists are called there: Google has labels too, and Outlook has categories. */
const listWord = (provider: string) =>
  provider === "icloud" ? say("list") : provider === "microsoft" ? say("category") : say("label");

/** The label-delete confirm's note for an account that is sending: what goes there with the label.
 *  `waits`: its Sync is paused, and what is owed goes once it is on. */
export const labelGoesWords = (label: string, acct: string, provider: string, waits = false) =>
  waits
    ? say("PM also deletes the {provider} {label} in {provider2} ({acct}) once Sync is on again.", {
        provider: listWord(provider),
        label,
        provider2: contactsBookName(provider),
        acct,
      })
    : say("PM also deletes the {provider} {label} in {provider2} ({acct}).", {
        provider: listWord(provider),
        label,
        provider2: contactsBookName(provider),
        acct,
      });

/** Under those notes: how far Undo reaches. A list deleted there can't be had back, only made again. */
export const labelUndoWords = (accounts: number) =>
  accounts === 1
    ? say(
        "If PM hasn't deleted it there when you undo, it stays as it was. If it has, PM makes a new one, with only the people it syncs there.",
      )
    : say(
        "Where PM hasn't deleted it yet when you undo, it stays as it was. Where it has, PM makes a new one, with only the people it syncs there.",
      );

/** In place of both when PM couldn't read which accounts have the label. */
export const LABEL_ACCOUNTS_UNKNOWN = say(
  "PM couldn't check which accounts have this label. If you keep lists in sync with one PM sends to, PM deletes it there too.",
);

/** The label-delete confirm's note for an account that is not sending (spec 7.5, Labels). An
 *  unchanged iCloud list, or an Outlook category, is read again only when PM reads the whole address book
 *  (a Copy again, or Keep in sync's weekly full read), not at every sync. */
export const labelStaysWords = (acct: string, provider = "google") =>
  provider === "google"
    ? canSendTo(provider)
      ? say(
          "Its {provider} stays in {provider2} for {acct}, and will come back as a label on the next sync unless you turn sending on.",
          { provider: listWord(provider), provider2: contactsBookName(provider), acct },
        )
      : say(
          "Its {provider} stays in {provider2} for {acct}, and will come back as a label on the next sync.",
          { provider: listWord(provider), provider2: contactsBookName(provider), acct },
        )
    : canSendTo(provider)
      ? say(
          "Its {provider} stays in {provider2} for {acct}, and can come back as a label the next time PM reads all of its contacts unless you turn sending on.",
          { provider: listWord(provider), provider2: contactsBookName(provider), acct },
        )
      : say(
          "Its {provider} stays in {provider2} for {acct}, and can come back as a label the next time PM reads all of its contacts.",
          { provider: listWord(provider), provider2: contactsBookName(provider), acct },
        );

// --- The import's ticks (P1, spec 9.2) --------------------------------------------------------------

/** The most people in a file a tick would add: new ones with no look-alike in PM. The import also
 *  holds back pairs inside the file and same-name pairs, so the result's count is the exact one and
 *  can be lower; the screen says so, and draws no tick when this is 0. */
export const offerCount = (p: { people: number; already: number; look_alike: number }): number =>
  Math.max(0, p.people - p.already - p.look_alike);

/** "Also add these 12 people to Google Contacts (you@example.com)". */
export const offerTickWords = (n: number, acct: string, provider = "google") =>
  sayCount(
    n,
    "Also add this 1 person to {provider} ({acct})",
    "Also add these {n} people to {provider} ({acct})",
    { provider: contactsBookName(provider), acct },
  );

/** "Review before adding to Google: 3 people". */
export const offerReviewWords = (k: number, providers: readonly string[] = ["google"]) =>
  sayCount(
    k,
    "Review before adding to {providers}: {n} person",
    "Review before adding to {providers}: {n} people",
    { providers: providerNames(providers) },
  );

/** What the result says a tick did. */
export const offerAddedWords = (n: number, acct: string, provider = "google") =>
  n === 0
    ? say("Nobody was added to {provider} ({acct}).", {
        provider: contactsBookName(provider),
        acct,
      })
    : sayCount(
        n,
        "Added {n} person to {provider} ({acct}). PM sends them at its next send.",
        "Added {n} people to {provider} ({acct}). PM sends them at its next send.",
        { provider: contactsBookName(provider), acct },
      );
