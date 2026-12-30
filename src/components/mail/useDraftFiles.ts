// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The files that go along with a mail being written. PM keeps a copy of each with the draft, so what the
// last look names is what goes, whatever becomes of the file on the computer. The files of a mail that is
// handed on are fetched from the mailbox by themselves; without them it can still go, and says so.

import { useCallback, useEffect, useRef, useState } from "react";
import { attachToMailDraft, bringMailFiles, dropMailDraftFile } from "../../lib/ipc";
import type { MailDraft } from "../../lib/types";

export function useDraftFiles(first: MailDraft, onChanged: () => void) {
  const { id } = first;
  const [files, setFiles] = useState(first.files);
  const [left, setLeft] = useState(first.files_left);
  const [getting, setGetting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The fetch that runs, and whether it brought them.
  const run = useRef<Promise<boolean> | null>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const take = (d: MailDraft) => {
    setFiles(d.files);
    setLeft(d.files_left);
    changed.current();
  };

  const bring = useCallback(() => {
    if (run.current) return;
    setGetting(true);
    setFailed(null);
    run.current = bringMailFiles(id).then(
      (d) => {
        take(d);
        return true;
      },
      (e) => {
        setFailed(String(e));
        return false;
      },
    );
    void run.current.then(() => {
      run.current = null;
      setGetting(false);
    });
  }, [id]);

  const wants = first.state === "draft" && first.files_left > 0;
  const [atFirst] = useState(wants);
  useEffect(() => {
    if (atFirst) bring();
  }, [atFirst, bring]);

  const change = async (what: Promise<MailDraft | null>) => {
    setError(null);
    try {
      const d = await what;
      if (d) take(d);
    } catch (e) {
      setError(String(e));
    }
  };

  return {
    files,
    left,
    getting,
    adding,
    failed,
    error,
    bring,
    /** Wait for the files that are on their way. False when they just failed to come. */
    settled: () => run.current ?? Promise.resolve(true),
    add: async () => {
      setAdding(true);
      await change(attachToMailDraft(id));
      setAdding(false);
    },
    drop: (file: number) => change(dropMailDraftFile(id, file)),
  };
}
