// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The linked contacts accounts and what each has no box for, for the editor's notes. Read once as the
// editor opens (the store's own memory, no network); until it lands, or if it can't be read, nothing is
// said.

import { useEffect, useState } from "react";
import { contactsStoredWhere } from "../../lib/ipc";
import { asStoredWhere } from "../../lib/storedWhere";
import type { StoredAccount } from "../../lib/types";

export function useLinkedBoxes(): StoredAccount[] {
  const [accounts, setAccounts] = useState<StoredAccount[]>([]);
  useEffect(() => {
    let live = true;
    contactsStoredWhere(null)
      .then((v) => live && setAccounts(asStoredWhere(v)?.accounts ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return accounts;
}
