// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mails being written: which there are, which one is open, and starting another.

import { useCallback, useEffect, useRef, useState } from "react";
import { mailDrafts, onMailChanged, startMailDraft } from "../../lib/ipc";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { MailDraft, MailDraftKind } from "../../lib/types";

export function useDrafts() {
  const [drafts, setDrafts] = useState<MailDraft[]>([]);
  const [open, setOpen] = useState<MailDraft | null>(null);
  const [starting, setStarting] = useState<MailDraftKind | null>(null);
  const [error, setError] = useState<string | null>(null);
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
    reload,
    show: (d: MailDraft | null) => {
      asked.current++;
      setStarting(null);
      setError(null);
      setOpen(d);
    },
    start: async (o: { kind: MailDraftKind; sourceId?: string; about?: number }) => {
      const n = ++asked.current;
      setStarting(o.kind);
      setError(null);
      try {
        const draft = await startMailDraft(o);
        // Another mail was opened meanwhile: this one waits in the list.
        if (n === asked.current) setOpen(draft);
        void reload();
      } catch (e) {
        if (n === asked.current) setError(String(e));
      } finally {
        if (n === asked.current) setStarting(null);
      }
    },
  };
}
