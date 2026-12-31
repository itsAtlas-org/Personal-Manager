// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where a person's details are stored, said quietly on their record: beside each thing that isn't in every
// linked place, once under each heading that is PM's own, and one line near Sources for all the rest. With
// nothing linked, nothing is drawn. The editor says before a save when an account has no box for a kind.
//
// The record hands the answer down as a context, so a line of any section can say its own note without
// the sections passing it along. What each note says is `lib/storedWhere.ts`'s.

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { contactsStoredWhere } from "../../lib/ipc";
import {
  asStoredWhere,
  closingWords,
  headerNotes,
  noBoxWords,
  noteOn,
  ownNote,
  type Box,
} from "../../lib/storedWhere";
import type { Person, StoredAccount, StoredField, StoredWhere } from "../../lib/types";
import type { ContactsState } from "./useContactsState";
import { say } from "../../kit/lib/words";

const Where = createContext<StoredWhere | null>(null);

/** Reads where `person` is stored, again whenever their record or the accounts are read again. Nothing
 *  is asked while no account is known. */
export function StoredWhereProvider({
  person,
  contacts,
  children,
}: {
  person: Person | null;
  contacts: Pick<ContactsState, "accounts" | "statuses">;
  children: ReactNode;
}) {
  const [read, setRead] = useState<{ id: number; where: StoredWhere | null } | null>(null);
  const { accounts, statuses } = contacts;
  const any = accounts.length > 0;
  useEffect(() => {
    if (person === null || !any) return;
    let live = true;
    contactsStoredWhere(person.id)
      .then((v) => live && setRead({ id: person.id, where: asStoredWhere(v) }))
      // Not known is not said: an older answer could be wrong by now.
      .catch(() => live && setRead(null));
    return () => {
      live = false;
    };
  }, [person, any, accounts, statuses]);
  const where = any && person !== null && read?.id === person.id ? read.where : null;
  return <Where value={where}>{children}</Where>;
}

function Note({ children }: { children: ReactNode }) {
  return <p className="break-words text-xs text-ink3">{children}</p>;
}

/** The note on one thing of the record; nothing when it is everywhere. */
export function StoredNote({ field, id = null }: { field: StoredField; id?: number | null }) {
  const note = noteOn(useContext(Where), field, id);
  return note === null ? null : <Note>{note}</Note>;
}

/** The note under a heading, or on a line, that is PM's own. */
export function OwnNote({ what }: { what?: string }) {
  const note = ownNote(useContext(Where));
  if (note === null) return null;
  return <Note>{what ? say("{what}: only in PM", { what }) : note}</Note>;
}

/** The notes on the name, other names, the star and the labels, under the labels. */
export function HeaderNotes({ person }: { person: Person }) {
  const notes = headerNotes(useContext(Where), person);
  if (notes.length === 0) return null;
  return (
    <ul
      aria-label={say("Where their name, star and labels are stored")}
      className="m-0 flex list-none flex-col gap-0.5 p-0"
    >
      {notes.map((note) => (
        <li key={note} className="break-words text-xs text-ink3">
          {note}
        </li>
      ))}
    </ul>
  );
}

/** "Everything else here is in PM, Google and iCloud." */
export function ClosingLine({ person }: { person: Person }) {
  const words = closingWords(useContext(Where), person);
  return words === null ? null : <Note>{words}</Note>;
}

// --- the editor ------------------------------------------------------------------------------------------

/** Under an editor section: each kind in it that an account the person is in has no box for. */
export function NoBoxNotes({
  linked,
  into,
  boxes,
  isMe,
}: {
  linked: readonly StoredAccount[];
  /** The accounts the person is in, or is being added to. */
  into: readonly { provider: string; account: string }[];
  boxes: readonly Box[];
  /** The user's own record. */
  isMe: boolean;
}) {
  const notes = boxes.flatMap((box) => noBoxWords(linked, into, box, isMe) ?? []);
  return notes.map((note) => <Note key={note}>{note}</Note>);
}
