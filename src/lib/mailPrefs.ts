// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Mail tab remembers. Whether mails show as words alone, whether a conversation is one row, and what its first column shows: whether the separate inboxes are folded away under "All
// inboxes", whose folders are folded away, and which entries the user hid. The entries are named by mail address and folder
// name, so this lives in the encrypted store under `mail_ui` (see storedPrefs.ts), never in the
// webview's localStorage. An entry is hidden by name and not by row, so it stays hidden when an account
// is removed and turned on again.

import { useCallback, useEffect, useState } from "react";
import { readStored, writeStored } from "./storedPrefs";
import type { MailAccount, MailFolder } from "./types";

const PREF_KEY = "mail_ui";

/** The name an inbox is hidden by. */
export const inboxEntry = (account: Pick<MailAccount, "address">) =>
  `inbox:${account.address.toLowerCase()}`;

/** The name all folders of an account are hidden by, and folded by. */
export const foldersEntry = (account: Pick<MailAccount, "address">) =>
  `folders:${account.address.toLowerCase()}`;

/** The name the folders of all accounts together are hidden by, and folded by. */
export const ALL_FOLDERS = "folders:";

/** The name one of those is hidden by. */
export const allEntry = (what: MailFolder["role"] | "starred" | "everything") => `all:${what}`;

/** The name one of the lists PM makes itself is hidden by. */
export const listEntry = (list: "you" | "others" | "newsletters") => `list:${list}`;

/** The name a tag is hidden by. */
export const tagEntry = (tag: { id: number }) => `tag:${tag.id}`;

/** The name an account's starred mail is hidden by. */
export const starredEntry = (account: Pick<MailAccount, "address">) =>
  `starred:${account.address.toLowerCase()}`;

/** The name PM's line about mails it couldn't read is put away by. With more of them it is back. */
export const leftOutEntry = ({ address, live }: Pick<MailAccount, "address" | "live">) =>
  `left:${address.toLowerCase()}/${live.left_out?.mails}/${live.left_out?.code}`;

/** The name a folder is hidden by. */
export const folderEntry = (
  account: Pick<MailAccount, "address">,
  folder: Pick<MailFolder, "name">,
) => `folder:${account.address.toLowerCase()}/${folder.name}`;

export interface MailPrefs {
  /** The separate inboxes are folded away: only All inboxes is there. */
  accountsClosed: boolean;
  /** The accounts whose folders are folded away, by `foldersEntry`. */
  foldersClosed: ReadonlySet<string>;
  /** The folders whose own folders are to be seen, by `folderEntry`. The others are folded. */
  foldersOpen: ReadonlySet<string>;
  hidden: ReadonlySet<string>;
  /** Mails are shown as words alone. */
  wordsOnly: boolean;
  /** The list has one row for a conversation. */
  stacked: boolean;
}

const names = (stored: unknown): Set<string> =>
  new Set((Array.isArray(stored) ? stored : []).filter((x): x is string => typeof x === "string"));

export function readMailPrefs(): MailPrefs {
  const blob = readStored(PREF_KEY);
  return {
    accountsClosed: blob.accountsClosed === true,
    foldersClosed: names(blob.foldersClosed),
    foldersOpen: names(blob.foldersOpen),
    hidden: names(blob.hidden),
    wordsOnly: blob.wordsOnly === true,
    stacked: blob.stacked === true,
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
  const setWordsOnly = useCallback((wordsOnly: boolean) => {
    writeStored(PREF_KEY, { wordsOnly });
    setPrefs((p) => ({ ...p, wordsOnly }));
  }, []);
  const setStacked = useCallback((stacked: boolean) => {
    writeStored(PREF_KEY, { stacked });
    setPrefs((p) => ({ ...p, stacked }));
  }, []);
  const put = useCallback(
    (list: "hidden" | "foldersClosed" | "foldersOpen", entry: string, on: boolean) => {
      // From the store and not from what was drawn, so two quick choices both stay.
      const now = new Set(readMailPrefs()[list]);
      if (on) now.add(entry);
      else now.delete(entry);
      writeStored(PREF_KEY, { [list]: [...now].sort() });
      setPrefs((p) => ({ ...p, [list]: now }));
    },
    [],
  );
  const setShown = useCallback(
    (entry: string, shown: boolean) => put("hidden", entry, !shown),
    [put],
  );
  const setFoldersClosed = useCallback(
    (entry: string, closed: boolean) => put("foldersClosed", entry, closed),
    [put],
  );
  const setFolderOpen = useCallback(
    (entry: string, open: boolean) => put("foldersOpen", entry, open),
    [put],
  );
  return {
    ...prefs,
    setAccountsClosed,
    setFoldersClosed,
    setFolderOpen,
    setShown,
    setWordsOnly,
    setStacked,
  };
}

/** Whether PM's list of flights, trains and stays looks in the mail each time it opens (INVARIANTS.md I-47). */
export const lookInMailAlways = (): boolean => readStored(PREF_KEY).bookingsAlways === true;

export const setLookInMailAlways = (always: boolean): void =>
  writeStored(PREF_KEY, { bookingsAlways: always });
