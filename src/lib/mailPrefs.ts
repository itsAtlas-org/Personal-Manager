// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Mail tab's list of inboxes shows: whether the separate inboxes are folded away under "All
// inboxes", and which of its entries the user hid. The entries are named by mail address and folder
// name, so this lives in the encrypted store under `mail_ui` (see storedPrefs.ts), never in the
// webview's localStorage. An entry is hidden by name and not by row, so it stays hidden when an account
// is removed and turned on again.

import { useCallback, useEffect, useState } from "react";
import { readStored, writeStored } from "./storedPrefs";
import type { MailAccount, MailFolder } from "./types";

const PREF_KEY = "mail_ui";

/** The name an inbox is hidden by. Its folders go with it. */
export const inboxEntry = (account: Pick<MailAccount, "address">) =>
  `inbox:${account.address.toLowerCase()}`;

/** The name a folder is hidden by. */
export const folderEntry = (
  account: Pick<MailAccount, "address">,
  folder: Pick<MailFolder, "name">,
) => `folder:${account.address.toLowerCase()}/${folder.name}`;

export interface MailPrefs {
  /** The separate inboxes are folded away: only All inboxes is there. */
  accountsClosed: boolean;
  hidden: ReadonlySet<string>;
}

export function readMailPrefs(): MailPrefs {
  const blob = readStored(PREF_KEY);
  const hidden = Array.isArray(blob.hidden) ? blob.hidden : [];
  return {
    accountsClosed: blob.accountsClosed === true,
    hidden: new Set(hidden.filter((x): x is string => typeof x === "string")),
  };
}

/** The choices, kept in step with the store (which fills a moment after the app opens). */
export function useMailPrefs() {
  const [prefs, setPrefs] = useState(readMailPrefs);
  useEffect(() => {
    const again = () => setPrefs(readMailPrefs());
    window.addEventListener("pm:settings-changed", again);
    return () => window.removeEventListener("pm:settings-changed", again);
  }, []);
  const setAccountsClosed = useCallback((accountsClosed: boolean) => {
    writeStored(PREF_KEY, { accountsClosed });
    setPrefs((p) => ({ ...p, accountsClosed }));
  }, []);
  const setShown = useCallback((entry: string, shown: boolean) => {
    // From the store and not from what was drawn, so two quick choices both stay.
    const hidden = new Set(readMailPrefs().hidden);
    if (shown) hidden.delete(entry);
    else hidden.add(entry);
    writeStored(PREF_KEY, { hidden: [...hidden].sort() });
    setPrefs((p) => ({ ...p, hidden }));
  }, []);
  return { ...prefs, setAccountsClosed, setShown };
}
