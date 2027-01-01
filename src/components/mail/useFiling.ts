// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Filing mail from the Mail tab: which folder PM expects for what is on screen, what is ready to be
// sorted, and a press on a folder with its undo. A mail that is on its way leaves the list at once and
// comes back if the server didn't take it.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  binMail,
  expectedMailFolders,
  fileMail,
  mailReadyToFile,
  makeMailFolder,
  undoMailFiling,
} from "../../lib/ipc";
import { filedWords, type FiledAs } from "../../lib/mail";
import type {
  MailAccount,
  MailExpected,
  MailFiled,
  MailReady,
  MailRow,
  MailToFile,
} from "../../lib/types";
import { say } from "../../kit/lib/words";

export interface FilingNote {
  text: string;
  /** The same with the whole name of the folder, for when it is pointed at. */
  title?: string;
  /** It didn't all go well, so none of the words may be cut off. */
  trouble?: boolean;
  /** What it tells of can be taken back. */
  undo?: boolean;
}

/** What can be taken back: a press that moved mail, or something PM did in its own copy. */
type Step = number | (() => Promise<void>);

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
  /** What can be taken back, the newest last. */
  const steps = useRef<Step[]>([]);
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
  const file = (mails: MailToFile[], folder: string | null, archived = false) =>
    send(
      mails.map((m) => m.id),
      () => fileMail(mails),
      folder,
      archived ? "archived" : "moved",
    );

  /** Move mails to the bin of their account. */
  const bin = (ids: number[]) => send(ids, () => binMail(ids), null, "binned");

  function send(
    ids: number[],
    ask: () => Promise<MailFiled>,
    folder: string | null,
    as: FiledAs,
  ): Promise<void> {
    leave(ids, true);
    setNote(null);
    return inTurn(async () => {
      try {
        saying(await ask(), folder, as);
      } catch (e) {
        setNote({ text: String(e), trouble: true });
      }
      // The list is read again first, so a mail that went doesn't flash up.
      await reload();
      leave(ids, false);
    });
  }

  function saying(done: MailFiled, folder: string | null, as: FiledAs) {
    if (done.press !== null) steps.current.push(done.press);
    setNote({
      text: filedWords(done, folder, as),
      title: filedWords(done, folder, as, true),
      trouble: done.stopped !== null || done.missing > 0,
      undo: done.press !== null,
    });
  }

  /** Say what a new rule did with the mail that was there, which is taken back like a press. */
  async function did(done: MailFiled, folder: string | null, archived: boolean) {
    saying(done, folder, archived ? "archived" : "moved");
    await reload();
  }

  /** Say what was done without moving any mail, and how it is taken back. */
  function could(text: string, back: () => Promise<void>) {
    steps.current.push(back);
    setNote({ text, undo: true });
  }

  /** Take back the newest that wasn't yet. Pressed again, the one before it. */
  const undo = () =>
    inTurn(async () => {
      const step = steps.current.pop();
      if (typeof step === "number") await putBack(step);
      else if (step) await takeBack(step);
    });

  async function takeBack(step: () => Promise<void>) {
    try {
      await step();
      setNote(null);
    } catch (e) {
      steps.current.push(step);
      setNote({ text: String(e), trouble: true, undo: true });
    }
    await reload();
  }

  async function putBack(press: number) {
    setNote({ text: say("Putting it back…") });
    try {
      const done = await undoMailFiling(press);
      // What the server didn't take back can be tried again.
      if (done.stopped) steps.current.push(press);
      setNote({
        text:
          done.stopped ??
          (done.moved.length === 0 && done.missing > 0
            ? say("It isn’t in that folder any more.")
            : say("Put back.")),
        trouble: done.stopped !== null,
        undo: done.stopped !== null,
      });
    } catch (e) {
      steps.current.push(press);
      setNote({ text: String(e), trouble: true, undo: true });
    }
    await reload();
  }

  const make = useCallback((sourceId: string, name: string) => makeMailFolder(sourceId, name), []);

  return { expected, ready, leaving, note, setNote, file, bin, did, could, undo, make };
}
