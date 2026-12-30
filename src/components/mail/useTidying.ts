// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The piles of a large inbox that are on their way to a folder, read again whenever the mail changes.

import { useCallback, useEffect, useRef, useState } from "react";
import { mailTidyMoves } from "../../lib/ipc";
import type { MailAccount, MailMove } from "../../lib/types";

export function useTidying(accounts: readonly MailAccount[] | null) {
  const [moves, setMoves] = useState<MailMove[]>([]);
  const asked = useRef(0);
  const reload = useCallback(async () => {
    const n = ++asked.current;
    // Without an answer the mail is as it was.
    await mailTidyMoves().then(
      (m) => n === asked.current && setMoves(m),
      () => {},
    );
  }, []);
  const linked = accounts !== null && accounts.length > 0;
  useEffect(() => {
    // `accounts` is read again with every change of the mail.
    if (linked) void reload();
  }, [accounts, linked, reload]);
  /** The one that moves right now. */
  const now = moves.filter((m) => m.state === "moving" || m.state === "back").pop() ?? null;
  return { moves, now, reload };
}
