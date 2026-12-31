// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mails being written: which there are, which one is open, and starting another.

import { useCallback, useEffect, useRef, useState } from "react";
import { mailDrafts, onMailChanged, saveMailDraft, startMailDraft } from "../../lib/ipc";
import { editOf } from "../../lib/mailDraft";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { MailDraft, MailDraftKind, MailParty } from "../../lib/types";

export function useDrafts() {
  const [drafts, setDrafts] = useState<MailDraft[]>([]);
  const [open, setOpen] = useState<MailDraft | null>(null);
  const [starting, setStarting] = useState<MailDraftKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What the assistant is to write in one that was just begun. */
  const [toWrite, setToWrite] = useState<{ id: number; words: string } | null>(null);
  const asked = useRef(0);

  const reload = useCallback(async () => {
    const all = await mailDrafts().catch(() => null);
    if (all === null) return;
    setDrafts(all);
    // What became of the open one is news to its page; what is written there is that page's own.
    // One that was on its way and is gone went out.
    setOpen((o) => all.find((d) => d.id === o?.id) ?? (o?.state === "sending" ? null : o));
  }, []);
  useEffect(() => {
    void reload();
    return subscribeUntilCleanup(() => onMailChanged(() => void reload()));
  }, [reload]);

  return {
    drafts,
    open,
    starting,
    error,
    toWrite,
    reload,
    show: (d: MailDraft | null) => {
      asked.current++;
      setStarting(null);
      setError(null);
      setToWrite(null);
      setOpen(d);
    },
    /** `words`: what the assistant is to write in it. */
    start: async ({
      to,
      words,
      ...o
    }: {
      kind: MailDraftKind;
      sourceId?: string;
      about?: number;
      to?: MailParty[];
      words?: string;
    }) => {
      const n = ++asked.current;
      setStarting(o.kind);
      setError(null);
      try {
        let draft = await startMailDraft(o);
        if (to?.length) draft = await saveMailDraft(draft.id, { ...editOf(draft), to });
        // Another mail was opened meanwhile: this one waits in the list.
        if (n === asked.current) {
          setToWrite(words === undefined ? null : { id: draft.id, words });
          setOpen(draft);
        }
        void reload();
      } catch (e) {
        if (n === asked.current) setError(String(e));
      } finally {
        if (n === asked.current) setStarting(null);
      }
    },
  };
}
