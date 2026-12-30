// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Filing mail from the Mail tab: which folder PM expects for what is on screen, what is ready to be
// sorted, and a press on a folder with its undo. A mail that is on its way leaves the list at once and
// comes back if the server didn't take it.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  expectedMailFolders,
  fileMail,
  mailReadyToFile,
  makeMailFolder,
  undoMailFiling,
} from "../../lib/ipc";
import { filedWords } from "../../lib/mail";
import type {
  MailAccount,
  MailExpected,
  MailFiled,
  MailReady,
  MailRow,
  MailToFile,
} from "../../lib/types";

export interface FilingNote {
  text: string;
  /** The press it tells of, while that can be taken back. */
  press: number | null;
}

interface Wanted {
  accounts: readonly MailAccount[] | null;
  /** The mails to say a folder for. */
  rows: readonly MailRow[] | null;
  openId: number | null;
  reload: () => Promise<unknown>;
}

export function useFiling({ accounts, rows, openId, reload }: Wanted) {
  const [expected, setExpected] = useState<Record<number, MailExpected>>({});
  const [ready, setReady] = useState<MailReady[]>([]);
  const [leaving, setLeaving] = useState<ReadonlySet<number>>(new Set());
  const [note, setNote] = useState<FilingNote | null>(null);
  const asked = useRef({ expected: 0, ready: 0 });
  /** The presses that can be taken back, the newest last. */
  const presses = useRef<number[]>([]);
  /** One after the other: an undo waits for the press before it to be through. */
  const turn = useRef<Promise<void>>(Promise.resolve());
  const inTurn = (step: () => Promise<void>) =>
    (turn.current = turn.current.catch(() => {}).then(step));

  useEffect(() => {
    const ids = [...new Set([...(rows ?? []).map((r) => r.id), ...(openId ? [openId] : [])])];
    const n = ++asked.current.expected;
    if (ids.length === 0) return;
    // Without an answer there is no button for it, and the folders are still there to pick from.
    expectedMailFolders(ids.slice(0, 500))
      .then((e) => n === asked.current.expected && setExpected(e))
      .catch(() => {});
  }, [rows, openId]);

  // Not while PM is copying the mailbox, which says so many times a minute.
  const settled = accounts !== null && !accounts.some((a) => a.live.reading);
  useEffect(() => {
    if (!settled) return;
    const n = ++asked.current.ready;
    mailReadyToFile()
      .then((r) => n === asked.current.ready && setReady(r))
      .catch(() => {});
  }, [accounts, settled]);

  const leave = (ids: readonly number[], gone: boolean) =>
    setLeaving((was) => {
      const next = new Set(was);
      for (const id of ids)
        if (gone) next.add(id);
        else next.delete(id);
      return next;
    });

  /** Move mails, and say what came of it. `folder` names where to, when it is one folder. */
  function file(mails: MailToFile[], folder: string | null, archived = false) {
    leave(
      mails.map((m) => m.id),
      true,
    );
    setNote(null);
    return inTurn(() => move(mails, folder, archived));
  }

  async function move(mails: MailToFile[], folder: string | null, archived: boolean) {
    const ids = mails.map((m) => m.id);
    try {
      const done = await fileMail(mails);
      if (done.press !== null) presses.current.push(done.press);
      setNote({ text: filedWords(done, folder, archived), press: done.press });
    } catch (e) {
      setNote({ text: String(e), press: null });
    }
    // The list is read again first, so a mail that went doesn't flash up.
    await reload();
    leave(ids, false);
  }

  /** Say what a new rule did with the mail that was there, which is taken back like a press. */
  async function did(done: MailFiled, folder: string | null, archived: boolean) {
    if (done.press !== null) presses.current.push(done.press);
    setNote({ text: filedWords(done, folder, archived), press: done.press });
    await reload();
  }

  /** Take back the newest press that wasn't yet. Pressed again, the one before it. */
  const undo = () =>
    inTurn(async () => {
      const press = presses.current.pop();
      if (press !== undefined) await putBack(press);
    });

  async function putBack(press: number) {
    setNote({ text: "Putting it back…", press: null });
    try {
      const done = await undoMailFiling(press);
      // What the server didn't take back can be tried again.
      if (done.stopped) presses.current.push(press);
      setNote({
        text:
          done.stopped ??
          (done.moved.length === 0 && done.missing > 0
            ? "It isn’t in that folder any more."
            : "Put back."),
        press: done.stopped ? press : null,
      });
    } catch (e) {
      presses.current.push(press);
      setNote({ text: String(e), press });
    }
    await reload();
  }

  const make = useCallback((sourceId: string, name: string) => makeMailFolder(sourceId, name), []);

  return { expected, ready, leaving, note, setNote, file, did, undo, make };
}
