// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words the Google Contacts screens use (spec 9.1, 9.4), checked alone. Times and dates are built
// from the same instant the code is given, through the same helpers, so each test passes at any hour
// and in any zone and under a 12-hour or 24-hour clock. Invented people only.

import { describe, expect, it } from "vitest";
import { formatClockIso, formatDateFull as fullDate } from "./format";
import { contactsApiDisabled } from "./contactsApiDisabled";
import {
  changeCount,
  changesWords,
  conflictLine,
  conflictValue,
  consentNote,
  didntKeepWords,
  fieldWords,
  isSending,
  keepPmWords,
  labelGoesWords,
  labelStaysWords,
  labelUndoWords,
  listsIntro,
  listsWords,
  mergeDeletesWords,
  modeWords,
  notSendingWords,
  offerAddedWords,
  offerCount,
  offerReviewWords,
  offerTickWords,
  sendGate,
  sendSwitchWords,
  turnOnWords,
  needsReconnect,
  offersKeepBoth,
  OUTLOOK_BLURB,
  removeIntro,
  signedOutNotice,
  signedOutWords,
  signsInAgainWords,
  sourceKind,
  sourceWords,
  statusLine,
  stillWaitingWords,
  waitingWords,
} from "./contactsWords";
import { HELP } from "./help";
import type { ContactChange, ContactsAccount, ContactsSyncStatus, PersonSource } from "./types";

const ME = "me@example.com";
const AT = "2026-11-26T09:14:00Z";

function account(over: Partial<ContactsAccount> = {}): ContactsAccount {
  return {
    provider: "google",
    email: ME,
    mode: "live",
    signed_in: true,
    needs_reconnect: false,
    sending: "off",
    links: 3,
    label_links: 0,
    paused_since: null,
    lists: { mode: "keep", copied: null },
    ...over,
  };
}

function status(over: Partial<ContactsSyncStatus> = {}): ContactsSyncStatus {
  return {
    provider: "google",
    account: ME,
    mode: "live",
    last_synced_at: AT,
    signed_out: false,
    changes_to_check: 0,
    skipped: 0,
    skipped_lists: 0,
    offline: false,
    backing_off: false,
    syncing: false,
    error: null,
    paused_since: null,
    ...over,
  };
}

function source(over: Partial<PersonSource> = {}): PersonSource {
  return {
    id: 1,
    provider: "google",
    account: ME,
    state: "linked",
    synced_at: AT,
    created_at: "2026-11-01T10:00:00Z",
    dirty: false,
    open_conflicts: 0,
    ...over,
  };
}

describe("status lines", () => {
  it("reads the last pass as a clock for Keep in sync and a dated line for Copy once", () => {
    expect(statusLine(account(), status())).toBe(`Synced ${formatClockIso(AT)}`);
    expect(statusLine(account({ mode: "once" }), status({ mode: "once" }))).toBe(
      `Copied on ${fullDate(AT)}`,
    );
    // The date always has its year, even inside the current one.
    expect(fullDate(AT)).toMatch(/^\d{2}-\d{2}-\d{4}$/);
  });

  it("says how many contacts the last complete sync left out, so a copy never reads as whole", () => {
    expect(statusLine(account({ mode: "once" }), status({ mode: "once", skipped: 3 }))).toBe(
      `Copied on ${fullDate(AT)}. PM couldn't take 3 contacts.`,
    );
    expect(statusLine(account({ mode: "once" }), status({ mode: "once", skipped: 1 }))).toBe(
      `Copied on ${fullDate(AT)}. PM couldn't take 1 contact.`,
    );
    expect(statusLine(account(), status({ skipped: 2 }))).toBe(
      `Synced ${formatClockIso(AT)}. PM couldn't take 2 contacts.`,
    );
  });

  // A list Apple never gives is no contact, so it is named as what it is.
  it("says how many lists PM went on without, apart from the contacts", () => {
    const line = (over: Partial<ContactsSyncStatus>) =>
      statusLine(account({ provider: "icloud" }), status({ provider: "icloud", ...over }));
    const synced = `Synced ${formatClockIso(AT)}`;
    expect(line({ skipped_lists: 1 })).toBe(`${synced}. PM couldn't read 1 list.`);
    expect(line({ skipped: 1, skipped_lists: 2 })).toBe(
      `${synced}. PM couldn't take 1 contact or read 2 lists.`,
    );
  });

  it("says offline with the last time, and nothing it can't vouch for before a first pass", () => {
    expect(statusLine(account(), status({ offline: true }))).toBe(
      `Offline, last synced ${formatClockIso(AT)}`,
    );
    expect(statusLine(account(), status({ last_synced_at: null }))).toBe("Not synced yet");
    expect(statusLine(account({ mode: "once" }), status({ last_synced_at: null }))).toBe(
      "Not copied yet",
    );
    expect(statusLine(account({ mode: null, signed_in: false }), undefined)).toBeNull();
  });

  it("gives the signed-out sentence when Google signed PM out or a restore lost the sign-in", () => {
    const sentence = `Google signed PM out of Contacts for ${ME}. Reconnect to keep syncing. Your people are safe in PM.`;
    expect(statusLine(account(), status({ signed_out: true }))).toBe(sentence);
    expect(statusLine(account({ needs_reconnect: true, signed_in: false }), undefined)).toBe(
      sentence,
    );
    expect(needsReconnect(account(), status({ signed_out: true }))).toBe(true);
  });

  it("shows the number Google refused a change with", () => {
    const why = "PM couldn't send all your changes to Google (Google error 400).";
    expect(statusLine(account(), status({ backing_off: true, error: why }))).toBe(why);
    expect(statusLine(account(), status({ error: why }))).toBe(
      `Synced ${formatClockIso(AT)}. ${why}`,
    );
    expect(stillWaitingWords("google", status({ error: why }))).toBe(why);
  });

  it("says on a record why a change still waits, only when the account has something to say", () => {
    const slow = "Google asked PM to slow down. PM tries again soon.";
    expect(stillWaitingWords("google", status({ backing_off: true }))).toBe(slow);
    expect(stillWaitingWords("google", status())).toBeNull();
    expect(stillWaitingWords("google", undefined)).toBeNull();
    // With the API off the record says where to turn it on, and nobody was throttled.
    const off =
      "PM couldn't read your contacts: the People API isn't turned on for your Google Cloud project.";
    expect(contactsApiDisabled(off)).not.toBeNull();
    const where =
      "Google's People API isn't turned on for your Google Cloud project. To turn it on, see Contacts in Settings, under Connectors.";
    expect(stillWaitingWords("google", status({ error: off }))).toBe(where);
    expect(stillWaitingWords("google", status({ backing_off: true, error: off }))).toBe(where);
  });

  // A pass stops, and a send fails, in fixed words of the backend's: the account says which.
  it("says why a pass stopped", () => {
    const why = "PM couldn't read all of Apple's lists, so it left everyone as they were.";
    const apple = (over: Partial<ContactsAccount> = {}) => account({ provider: "icloud", ...over });
    const failed = (over: Partial<ContactsSyncStatus> = {}) =>
      status({ provider: "icloud", backing_off: true, error: why, ...over });
    expect(statusLine(apple(), failed())).toBe(why);
    expect(
      statusLine(apple({ mode: "once" }), failed({ mode: "once", last_synced_at: null })),
    ).toBe(`Not copied yet. ${why}`);
    // Copying again stopped, after a copy that finished: the date and the reason both show.
    expect(statusLine(apple({ mode: "once" }), failed({ mode: "once" }))).toBe(
      `Copied on ${fullDate(AT)}. ${why}`,
    );
    expect(statusLine(apple({ mode: "once" }), failed({ mode: "once", skipped: 1 }))).toBe(
      `Copied on ${fullDate(AT)}. PM couldn't take 1 contact. ${why}`,
    );
    // A throttle has no sentence: it is waiting.
    expect(statusLine(apple(), failed({ error: null }))).toBe(
      "Apple asked PM to slow down. PM tries again soon.",
    );
    // Google's sentences are said the same way.
    expect(statusLine(account(), status({ backing_off: true, error: "words" }))).toBe("words");
    expect(
      statusLine(account({ mode: "once" }), status({ last_synced_at: null, error: "words" })),
    ).toBe("Not copied yet. words");
    expect(statusLine(account(), status({ backing_off: true, error: null }))).toBe(
      "Google asked PM to slow down. PM tries again soon.",
    );
  });

  it("still says a send failed once the wait is over, after the date", () => {
    const why = "PM couldn't send all your changes to Google.";
    expect(statusLine(account(), status({ backing_off: true, error: why }))).toBe(why);
    expect(statusLine(account(), status({ error: why }))).toBe(
      `Synced ${formatClockIso(AT)}. ${why}`,
    );
    expect(statusLine(account(), status({ error: why, skipped: 1 }))).toBe(
      `Synced ${formatClockIso(AT)}. PM couldn't take 1 contact. ${why}`,
    );
  });

  // Its own block says it, with the link that turns the API on.
  it("leaves the People API being off to its own block", () => {
    // The backend's own words (`contacts_accounts::api_disabled_error`).
    const off =
      "Google's People API isn't turned on for your Google Cloud project, so Contacts can't reach Google yet. Turn it on at https://console.cloud.google.com/apis/library/people.googleapis.com, wait a minute, then try again.";
    expect(contactsApiDisabled(off)).not.toBeNull();
    expect(statusLine(account(), status({ error: off }))).toBe(`Synced ${formatClockIso(AT)}`);
  });

  it("counts changes in the spec's words", () => {
    expect(changesWords(1)).toBe("1 change to check");
    expect(changesWords(3)).toBe("3 changes to check");
  });

  it("is sending only for a signed-in Keep in sync account with the switch on", () => {
    expect(isSending(account({ sending: "on" }))).toBe(true);
    expect(isSending(account({ sending: "paused" }))).toBe(false);
    expect(isSending(account({ sending: "needs_consent" }))).toBe(false);
    expect(isSending(account({ sending: "on", mode: "once" }))).toBe(false);
    expect(isSending(account({ sending: "on" }), status({ signed_out: true }))).toBe(false);
  });
});

describe("the question before sending turns on (E21)", () => {
  it("names the account, the people and the deletes, and leaves the delete clause out at zero", () => {
    const none = { changes: 12, deletes: 0, labels_renamed: 0, labels_deleted: 0, lists_new: 0 };
    expect(waitingWords(ME, none)).toBe(
      `12 people have changes PM hasn't sent to ${ME} yet. Send them now?`,
    );
    expect(waitingWords(ME, { ...none, deletes: 2 })).toBe(
      `12 people have changes PM hasn't sent to ${ME} yet. You also asked PM to delete 2 contacts from Google. Send them now?`,
    );
    expect(waitingWords(ME, { ...none, changes: 1, deletes: 1 })).toBe(
      `1 person has changes PM hasn't sent to ${ME} yet. You also asked PM to delete 1 contact from Google. Send them now?`,
    );
    // Only deletes wait: the people count is not zero people with changes.
    expect(waitingWords(ME, { ...none, changes: 0, deletes: 2 })).toBe(
      `2 contacts you asked PM to delete from Google haven't been sent to ${ME} yet. Send them now?`,
    );
    expect(waitingWords(ME, { ...none, changes: 0, deletes: 1 })).toBe(
      `1 contact you asked PM to delete from Google hasn't been sent to ${ME} yet. Send them now?`,
    );
  });

  it("asks nothing when nothing waits, and says label changes apart from people", () => {
    const nothing = { changes: 0, deletes: 0, labels_renamed: 0, labels_deleted: 0, lists_new: 0 };
    expect(waitingWords(ME, nothing)).toBe(null);
    const words = waitingWords(ME, { ...nothing, labels_renamed: 1, labels_deleted: 2 });
    expect(words).toBe(
      `1 label renamed and 2 labels deleted in PM, not sent to ${ME} yet. Send them now?`,
    );
  });

  it("names iCloud for an Apple account, and says how many new lists would be made", () => {
    const nothing = { changes: 0, deletes: 0, labels_renamed: 0, labels_deleted: 0, lists_new: 0 };
    const words = (over: Partial<typeof nothing>) =>
      waitingWords(ME, { ...nothing, ...over }, "icloud");
    expect(words({ changes: 3, lists_new: 2 })).toBe(
      `3 people have changes PM hasn't sent to ${ME} yet. PM will also make 2 new lists in iCloud. Send them now?`,
    );
    expect(words({ changes: 1, deletes: 1, labels_renamed: 1, lists_new: 1 })).toBe(
      `1 person has changes PM hasn't sent to ${ME} yet. You also asked PM to delete 1 contact from iCloud. Labels waiting to change in iCloud: 1 label renamed. PM will also make 1 new list in iCloud. Send them now?`,
    );
    expect(words({ deletes: 2, lists_new: 1 })).toBe(
      `2 contacts you asked PM to delete from iCloud haven't been sent to ${ME} yet. PM will also make 1 new list in iCloud. Send them now?`,
    );
    expect(words({ labels_deleted: 1, lists_new: 1 })).toBe(
      `1 label deleted in PM, not sent to ${ME} yet. PM will also make 1 new list in iCloud. Send them now?`,
    );
    expect(words({ lists_new: 2 })).toBe(
      `PM will make 2 new lists in iCloud for ${ME}. Send them now?`,
    );
  });

  it("names the fields Google didn't keep in plain words, never the backend's", () => {
    expect(didntKeepWords("google", ["given_name", "former_name", "birthday", "notes"])).toBe(
      "Google didn't keep: first name, former name, birthday, notes",
    );
    expect(didntKeepWords("icloud", ["something_new"])).toBe("iCloud didn't keep: field");
  });
});

describe("a person's Google rows", () => {
  it("tells each state apart", () => {
    const live = account({ sending: "on" });
    expect(sourceKind(source(), live)).toBe("synced");
    // Copy once forgets its sign-in, so the backend reports signed_in false: still "copied".
    expect(sourceKind(source(), account({ mode: "once", signed_in: false }))).toBe("copied");
    expect(sourceKind(source(), account({ signed_in: false }))).toBe("not_syncing");
    expect(sourceKind(source({ state: "local_only" }), live)).toBe("not_syncing");
    expect(sourceKind(source({ state: "pending_create", dirty: true }), live)).toBe("unsent");
    expect(sourceKind(source({ state: "pending_create", dirty: false }), live)).toBe("checking");
    expect(sourceKind(source({ state: "pending_delete" }), live)).toBe("waiting_delete");
    expect(sourceKind(source({ state: "gone" }), live)).toBe("gone");
    expect(sourceKind({ ...source(), provider: "vcard" }, undefined)).toBe("file");
    // A kept link on an account with no sign-in is "not syncing", never "in sync".
    expect(sourceKind(source(), account({ mode: null, signed_in: false }))).toBe("not_syncing");
  });

  it("words each one as the spec does", () => {
    expect(sourceWords(source(), "synced")).toBe(
      `In Google Contacts (${ME}), synced ${formatClockIso(AT)}`,
    );
    expect(sourceWords(source(), "copied")).toBe(
      `Copied from Google Contacts (${ME}) on ${fullDate(AT)}`,
    );
    expect(sourceWords(source(), "not_syncing")).toBe(`Not syncing (${ME})`);
    expect(sourceWords(source(), "unsent")).toBe("Waiting to send to Google.");
    expect(sourceWords(source(), "checking")).toBe("Checking whether Google has it.");
    expect(sourceWords(source(), "waiting_delete")).toBe("Waiting to delete in Google.");
    expect(sourceWords(source(), "gone")).toBe(
      `This contact was deleted in Google Contacts on ${fullDate(AT)}. PM keeps them until you decide.`,
    );
  });

  it("names iCloud on an Apple row that is waiting", () => {
    const apple: PersonSource = { ...source(), provider: "icloud" };
    expect(sourceWords(apple, "unsent")).toBe("Waiting to send to iCloud.");
    expect(sourceWords(apple, "checking")).toBe("Checking whether iCloud has it.");
    expect(sourceWords(apple, "waiting_delete")).toBe("Waiting to delete in iCloud.");
  });
});

describe("changes to check", () => {
  const conflict = (over = {}) => ({
    field: "birthday",
    pm: "1990-04-15",
    google: "1990-04-16",
    seen_at: AT,
    ...over,
  });

  it("counts every open conflict, and every other item as one", () => {
    const items: ContactChange[] = [
      {
        kind: "conflicts",
        provider: "google",
        account: ME,
        source_id: 1,
        person_id: 1,
        person_name: "Ada Example",
        conflicts: [conflict(), conflict({ field: "notes", pm: "a", google: "b" })],
      },
      {
        kind: "deleted",
        provider: "google",
        account: ME,
        source_id: 2,
        person_id: 2,
        person_name: "Ben",
        deleted_at: AT,
      },
      {
        kind: "label_deleted",
        provider: "google",
        account: ME,
        label_id: 4,
        label_name: "Friends",
      },
      {
        kind: "label_collides",
        provider: "google",
        account: ME,
        label_id: 5,
        label_name: "A",
        google_name: "B",
        can_merge: true,
        also_deletes: [],
      },
    ];
    expect(changeCount(items)).toBe(5);
  });

  it("words a conflict as in PM, in Google, with the field named plainly", () => {
    expect(
      conflictLine(conflict({ field: "notes", pm: "Likes tea", google: "Likes coffee" })),
    ).toBe("Notes: in PM “Likes tea”, in Google “Likes coffee”");
    expect(fieldWords({ field: "email", attribute: "label" })).toBe("Email label");
    expect(conflictValue({ field: "starred" }, null)).toBe("not starred");
    expect(conflictValue({ field: "notes" }, null)).toBe("nothing");
    // An item is its one-line value; an unknown shape is not guessed at.
    expect(conflictValue({ field: "email" }, { kind: "email", value: "ada@example.com" })).toBe(
      "ada@example.com",
    );
    expect(conflictValue({ field: "email" }, { odd: true })).toBe("something else");
  });

  it("words every attribute the merge can name, and 1 and 0 as yes and no", () => {
    // The names `people_google/merge.rs::attrs_for` emits (address parts are `map.rs`'s
    // ADDRESS_PARTS): none may reach the screen as a raw key.
    const words: Array<[string, string, string]> = [
      ["phone", "value", "Phone"],
      ["email", "label", "Email label"],
      ["email", "primary", "Email is the main one"],
      ["work", "parts.title", "Work job title"],
      ["work", "parts.department", "Work department"],
      ["work", "from", "Work start"],
      ["work", "to", "Work end"],
      ["work", "current", "Work is current"],
      ["school", "parts.field", "School field of study"],
      ["address", "parts.po_box", "Address PO box"],
      ["address", "parts.extended", "Address extra address line"],
      ["address", "parts.street", "Address street"],
      ["address", "parts.city", "Address city"],
      ["address", "parts.region", "Address region"],
      ["address", "parts.postal_code", "Address postal code"],
      ["address", "parts.country", "Address country"],
    ];
    for (const [field, attribute, said] of words) {
      expect(fieldWords({ field, attribute })).toBe(said);
      expect(said).not.toMatch(/[._]/);
    }
    // A name PM doesn't know yet is still readable.
    expect(fieldWords({ field: "address", attribute: "parts.sub_locality" })).toBe(
      "Address sub locality",
    );
    expect(
      conflictLine(conflict({ field: "work", attribute: "current", pm: "1", google: "0" })),
    ).toBe("Work is current: in PM yes, in Google no");
    expect(
      conflictLine(conflict({ field: "email", attribute: "primary", pm: "0", google: "1" })),
    ).toBe("Email is the main one: in PM no, in Google yes");
    expect(
      conflictLine(
        conflict({ field: "work", attribute: "parts.title", pm: "Engineer", google: "Manager" }),
      ),
    ).toBe("Work job title: in PM “Engineer”, in Google “Manager”");
    // A job's dates read as dates, an empty side as nothing.
    expect(conflictValue({ field: "work", attribute: "from" }, "2020-03")).toBe("03-2020");
    expect(conflictValue({ field: "work", attribute: "to" }, "")).toBe("nothing");
  });

  it("offers Keep both for a whole item only, and Keep PM's in PM only while not sending", () => {
    expect(offersKeepBoth({ item_key: "k" })).toBe(true);
    expect(offersKeepBoth({ item_key: "k", attribute: "label" })).toBe(false);
    expect(offersKeepBoth({})).toBe(false);
    expect(keepPmWords("open")).toBe("Keep PM's");
    expect(keepPmWords("sync")).toBe("Keep PM's (sends when Sync is on)");
    expect(keepPmWords("sending")).toBe("Keep PM's (in PM only)");
    expect(keepPmWords("both")).toBe("Keep PM's (in PM only)");
  });

  it("says a change that can't be written stays in PM, whatever the account is doing", () => {
    expect(keepPmWords("open", true)).toBe("Keep PM's (in PM only)");
    expect(offersKeepBoth({ item_key: "k", unwritable: true })).toBe(false);
    expect(
      conflictLine(
        { field: "notes", pm: "Short", google: "Long", seen_at: "", unwritable: true },
        "icloud",
      ),
    ).toBe(
      "Notes: in PM “Short”, in iCloud “Long”. PM can't write its own to iCloud without losing something there.",
    );
  });

  it("says that PM can't read a contact it has a change for", () => {
    const c = { field: "contact", pm: null, google: null, seen_at: "", unwritable: true };
    expect(conflictLine(c, "icloud")).toBe(
      "Their contact in iCloud Contacts has changed and PM can't read it any more. What you change here stays in PM until it can.",
    );
    expect(offersKeepBoth(c)).toBe(false);
  });
});

describe("the import tick", () => {
  it("counts the new people with no look-alike", () => {
    expect(offerCount({ people: 10, already: 3, look_alike: 2 })).toBe(5);
    expect(offerCount({ people: 2, already: 2, look_alike: 1 })).toBe(0);
  });

  it("names whose address book each sentence is about", () => {
    expect(offerTickWords(3, ME, "icloud")).toBe(
      `Also add these 3 people to iCloud Contacts (${ME})`,
    );
    expect(offerReviewWords(2, ["google", "icloud"])).toBe(
      "Review before adding to Google and iCloud: 2 people",
    );
    expect(offerAddedWords(1, ME, "icloud")).toBe(
      `Added 1 person to iCloud Contacts (${ME}). PM sends them at its next send.`,
    );
  });
});

describe("what sending to iCloud says", () => {
  it("says what iCloud has no box for stays in PM, and writes it nowhere else", () => {
    expect(consentNote("icloud")).toContain(
      "iCloud has no box for stars, schools, former names or custom fields, so those stay in PM",
    );
    // Everything `people_icloud::patch::holds` and `has_place` turn away.
    expect(consentNote("icloud")).toContain(
      "as do a second company or nickname, a job that has ended, when a job began, and a date with no day.",
    );
    expect(consentNote("icloud")).not.toContain("Google");
    expect(consentNote("google")).toContain("Google Contacts");
    expect(sendSwitchWords("icloud")).toBe("Send my PM changes to iCloud");
    expect(sendSwitchWords("google")).toBe("Send my PM changes to Google");
  });

  it("names everything of PM's own that never leaves it, at either provider", () => {
    for (const provider of ["google", "icloud"]) {
      expect(consentNote(provider), provider).toContain(
        "Relation to you, where you met, where they are now, how often to be in touch, map pins, your timeline, projects, and which day to mark a 29 February birthday never leave PM.",
      );
    }
  });

  it("says both ways a list or a Google label is deleted: with its label, and by a merge", () => {
    expect(consentNote("icloud")).toMatch(
      /only deletes an iCloud list when you delete that label in PM or merge it with another\.$/,
    );
    expect(consentNote("google")).toMatch(
      /only deletes a Google label when you delete that label in PM or merge it with another\.$/,
    );
    for (const id of ["settings-apple-writing", "settings-contacts-writing"]) {
      expect(HELP[id].body).toContain("only when you delete that label or merge it with another");
    }
  });

  it("says what goes with a deleted label, and no more of Undo than PM can keep", () => {
    expect(labelGoesWords("Tea", ME, "icloud")).toBe(
      `PM also deletes the list Tea in iCloud Contacts (${ME}).`,
    );
    expect(labelGoesWords("Tea", ME, "google", true)).toBe(
      `PM also deletes the label Tea in Google Contacts (${ME}) once Sync is on again.`,
    );
    expect(labelUndoWords(1)).toBe(
      "If PM hasn't deleted it there when you undo, it stays as it was. If it has, PM makes a new one, with only the people it syncs there.",
    );
  });

  it("says where a deleted label stays while the account isn't sending", () => {
    expect(labelStaysWords(ME, "google")).toBe(
      `Its label stays in Google Contacts for ${ME}, and will come back as a label on the next sync unless you turn sending on.`,
    );
    expect(labelStaysWords(ME, "icloud")).toBe(
      `Its list stays in iCloud Contacts for ${ME}, and can come back as a label the next time PM reads all of its contacts unless you turn sending on.`,
    );
  });

  it("says what a merge of two labels deletes, and when", () => {
    expect(mergeDeletesWords("icloud", ME, "open")).toBe(
      `“Merge them” also deletes the spare list in iCloud Contacts (${ME}).`,
    );
    expect(mergeDeletesWords("google", ME, "sending")).toBe(
      `“Merge them” also deletes the spare label in Google Contacts (${ME}) once PM is sending there; until then it can come back as a label.`,
    );
  });

  it("lets Sync alone be turned on for a paused Apple account that sends", () => {
    const paused = account({
      provider: "icloud",
      sending: "on",
      paused_since: "2026-12-18T12:00:00Z",
    });
    expect(sendGate(paused)).toBe("sync");
  });
});

describe("an Outlook account, which PM only reads", () => {
  const outlook = (over: Partial<ContactsAccount> = {}) =>
    account({ provider: "microsoft", ...over });
  const linked: PersonSource = { ...source(), provider: "microsoft" };

  it("reads as synced, copied or not syncing like the others, by Outlook's name", () => {
    expect(sourceKind(linked, outlook())).toBe("synced");
    expect(sourceKind(linked, outlook({ mode: "once", signed_in: false }))).toBe("copied");
    expect(sourceWords(linked, "synced")).toBe(
      `In Outlook Contacts (${ME}), synced ${formatClockIso(AT)}`,
    );
    expect(sourceWords(linked, "not_syncing")).toBe(`Not syncing with Outlook (${ME})`);
  });

  it("says a change stays in PM, and never what to turn on", () => {
    expect(notSendingWords(outlook(), "sending", false)).toBe(
      "PM only reads Outlook, so what you change here stays in PM.",
    );
    expect(notSendingWords(outlook({ mode: null }), "sending", true)).toBe(
      "PM only reads Outlook, so what you change here stays in PM.",
    );
  });

  it("names Microsoft for the sign-in and Outlook for the contacts", () => {
    expect(signedOutWords(ME, "microsoft")).toMatch(/^Microsoft signed PM out of Contacts for/);
    expect(signedOutNotice(ME, "microsoft")).toMatch(/^Microsoft signed PM out/);
    expect(signsInAgainWords("microsoft")).toBe("Opens Microsoft to sign in again.");
    expect(statusLine(outlook(), status({ provider: "microsoft", backing_off: true }))).toBe(
      "Microsoft asked PM to slow down. PM tries again soon.",
    );
    expect(removeIntro("microsoft", ME, true)).toMatch(/Microsoft keeps PM on its list of apps/);
    expect(removeIntro("microsoft", ME, true)).toMatch(/Outlook keeps its copy/);
  });

  it("never says a label or a change goes to Outlook", () => {
    const words = listsWords("microsoft");
    const all = [
      OUTLOOK_BLURB,
      modeWords("microsoft").once.detail,
      modeWords("microsoft").live.detail,
      listsIntro("microsoft"),
      ...Object.values(words).flatMap((w) => [w.label, w.detail]),
      labelStaysWords(ME, "microsoft"),
    ].join(" ");
    expect(all).not.toMatch(/Google|iCloud|sends? |sending|go to Outlook/);
    expect(all).toMatch(/categor/);
    expect(labelStaysWords(ME, "microsoft")).toBe(
      `Its category stays in Outlook Contacts for ${ME}, and can come back as a label the next time PM reads all of its contacts.`,
    );
  });

  it("has a help card that says PM only reads", () => {
    expect(HELP["settings-outlook-contacts"].body).toMatch(/PM only reads them/);
  });
});

describe("a paused account", () => {
  const paused = () => account({ sending: "on", paused_since: "2026-12-18T12:00:00Z" });

  it("isn't counted as sending, and its link reads Paused", () => {
    expect(isSending(account({ sending: "on" }))).toBe(true);
    expect(isSending(paused())).toBe(false);
    const source = {
      provider: "google",
      account: paused().email,
      state: "linked",
    } as PersonSource;
    expect(sourceKind(source, paused())).toBe("paused");
    expect(sourceWords(source, "paused")).toBe(`Paused: in Google Contacts (${paused().email})`);
  });

  it("waits for Sync alone only when Sync is all that is off", () => {
    expect(sendGate(account({ sending: "on" }))).toBe("open");
    expect(sendGate(paused())).toBe("sync");
    // Turning Sync on would do nothing for these: sending is off (or Paused) as well.
    for (const sending of ["off", "paused", "needs_consent"] as const) {
      expect(sendGate({ ...paused(), sending })).toBe("both");
      expect(sendGate(account({ sending }))).toBe("sending");
    }
    expect(sendGate(paused(), status({ signed_out: true }))).toBe("both");
    expect(sendGate(account({ provider: "icloud", sending: "off" }))).toBe("sending");
    // An account Contacts doesn't know.
    expect(sendGate(undefined)).toBe("sending");
    expect((["sync", "sending", "both"] as const).map(turnOnWords)).toEqual([
      "Turn Sync on",
      "Turn on sending",
      "Turn Sync and sending on",
    ]);
  });
});
