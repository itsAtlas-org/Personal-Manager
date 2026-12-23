// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one place the webview answers a Google Contacts question or changes what PM sends to Google
// (I-40). ESLint and `scripts/check-contacts-write-fence.mjs` let only this file import the contacts
// write wrappers, so every screen that does it comes through here, and nothing else (the chat, the
// briefing, a mod) can.
//
// None of these sends anything itself: each queues a change in the store and the backend's outbound
// pass sends it when the account is sending (spec 7.5). So a call answers at once, and Google hears
// of it at the next pass.

import { useMemo } from "react";
import {
  addPeopleToGoogle,
  answerContactsConflict,
  answerContactsDeleted,
  answerContactsLabelCollision,
  answerContactsLabelDeleted,
  contactsWaitingChanges,
  googleAccountsOfLabel,
  retryGoogleCreate,
  switchPersonInGoogle,
} from "../../lib/ipc";
import type {
  ContactConflictAnswer,
  ContactConflictRef,
  ContactDeletedAnswer,
  ContactLabelCollisionAnswer,
  ContactLabelDeletedAnswer,
} from "../../lib/types";

export interface ContactsWrites {
  /** How many changes (and deletes among them) wait to be sent for an account (E21's confirm). */
  /** `listsKept`: what would wait if the account's lists were kept in sync from now on. */
  waiting: (email: string, listsKept?: boolean) => ReturnType<typeof contactsWaitingChanges>;
  /** Keep PM's, Use Google's or Keep both for one "same field changed" question. */
  answerConflict: (
    sourceId: number,
    which: ContactConflictRef,
    answer: ContactConflictAnswer,
  ) => Promise<void>;
  /** Keep in PM only, Move to Trash or Add back to Google, for a contact deleted in Google. */
  answerDeleted: (sourceId: number, answer: ContactDeletedAnswer) => Promise<void>;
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
  /** "In Google Contacts" for one person; off may also delete the contact at Google (the tick). */
  switchPerson: (
    personId: number,
    email: string,
    on: boolean,
    deleteInGoogle: boolean,
  ) => Promise<void>;
  /** "Also add to Google Contacts" for people already in PM. Resolves to how many were added. */
  addPeople: (ids: number[], email: string) => Promise<number>;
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
      answerLabelDeleted: answerContactsLabelDeleted,
      answerLabelCollision: answerContactsLabelCollision,
      switchPerson: switchPersonInGoogle,
      addPeople: addPeopleToGoogle,
      retryCreate: retryGoogleCreate,
      labelAccounts: googleAccountsOfLabel,
    }),
    [],
  );
}
