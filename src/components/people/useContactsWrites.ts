// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one place the webview answers a Google or iCloud Contacts question or changes what PM sends to
// either (I-40). ESLint and `scripts/check-contacts-write-fence.mjs` let only this file import the contacts
// write wrappers, so every screen that does it comes through here, and nothing else (the chat, the
// briefing, a mod) can.
//
// None of these sends anything itself: each queues a change in the store and the backend's outbound
// pass sends it when the account is sending (spec 7.5). So a call answers at once, and the provider
// hears of it at the next pass.

import { useMemo } from "react";
import {
  addPeopleToGoogle,
  addPeopleToIcloud,
  answerContactsChangedDelete,
  answerContactsChangedListDelete,
  answerContactsConflict,
  answerContactsDeleted,
  answerContactsLabelCollision,
  answerContactsLabelDeleted,
  answerContactsUnwritableList,
  contactsWaitingChanges,
  googleAccountsOfLabel,
  retryGoogleCreate,
  switchPersonInGoogle,
  switchPersonInIcloud,
} from "../../lib/ipc";
import type {
  ContactChangedDeleteAnswer,
  ContactConflictAnswer,
  ContactConflictRef,
  ContactDeletedAnswer,
  ContactLabelCollisionAnswer,
  ContactLabelDeletedAnswer,
} from "../../lib/types";

export interface ContactsWrites {
  /** How many changes (and deletes among them) wait to be sent for an account (E21's confirm), of either
   *  provider. `listsKept`: what would wait if the account's lists were kept in sync from now on. */
  waiting: typeof contactsWaitingChanges;
  /** Keep PM's, Use Google's or Keep both for one "same field changed" question. */
  answerConflict: (
    sourceId: number,
    which: ContactConflictRef,
    answer: ContactConflictAnswer,
  ) => Promise<void>;
  /** Keep in PM only, Move to Trash or Add back to Google, for a contact deleted in Google. */
  answerDeleted: (sourceId: number, answer: ContactDeletedAnswer) => Promise<void>;
  /** Delete it there anyway or keep it there, for a contact that changed before PM deleted it. */
  answerChangedDelete: (sourceId: number, answer: ContactChangedDeleteAnswer) => Promise<void>;
  /** The same for an iCloud list that changed after its label was deleted in PM. */
  answerChangedListDelete: typeof answerContactsChangedListDelete;
  /** Seen: PM can't change this label's iCloud list. */
  answerUnwritableList: typeof answerContactsUnwritableList;
  /** Delete the label in PM or keep it in PM only, for a label deleted in Google. */
  answerLabelDeleted: (
    provider: string,
    email: string,
    labelId: number,
    answer: ContactLabelDeletedAnswer,
  ) => Promise<void>;
  /** Keep PM's name or merge them, for a Google rename onto another label's name. */
  answerLabelCollision: (
    provider: string,
    email: string,
    labelId: number,
    answer: ContactLabelCollisionAnswer,
  ) => Promise<void>;
  /** "In Google Contacts" or "In iCloud Contacts" for one person, by the link whose row was used (null
   *  where they have none); off may also delete the contact there (the tick). */
  switchPerson: (
    provider: string,
    personId: number,
    email: string,
    sourceId: number | null,
    on: boolean,
    deleteThere: boolean,
  ) => Promise<void>;
  /** "Also add to Google Contacts" (or iCloud) for people already in PM. Resolves to how many were
   *  added. */
  addPeople: (provider: string, ids: number[], email: string) => Promise<number>;
  /** Send a create again after Google never showed it. */
  retryCreate: (sourceId: number) => Promise<void>;
  /** The accounts a label is a group in, and whether each is sending (the label-delete confirm). */
  labelAccounts: (labelId: number) => ReturnType<typeof googleAccountsOfLabel>;
}

/** The writes, as one stable object. */
export function useContactsWrites(): ContactsWrites {
  return useMemo(
    () => ({
      waiting: contactsWaitingChanges,
      answerConflict: answerContactsConflict,
      answerDeleted: answerContactsDeleted,
      answerChangedDelete: answerContactsChangedDelete,
      answerChangedListDelete: answerContactsChangedListDelete,
      answerUnwritableList: answerContactsUnwritableList,
      answerLabelDeleted: answerContactsLabelDeleted,
      answerLabelCollision: answerContactsLabelCollision,
      switchPerson: (provider: string, ...args: Parameters<typeof switchPersonInGoogle>) =>
        (provider === "icloud" ? switchPersonInIcloud : switchPersonInGoogle)(...args),
      addPeople: (provider: string, ids: number[], email: string) =>
        (provider === "icloud" ? addPeopleToIcloud : addPeopleToGoogle)(ids, email),
      retryCreate: retryGoogleCreate,
      labelAccounts: googleAccountsOfLabel,
    }),
    [],
  );
}
