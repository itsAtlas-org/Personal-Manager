// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail tab (#1450): the inboxes, the list, and one mail. It reads PM's own encrypted copy. A mail
// opened here is remembered in PM only; what changes the mailbox is a press on a folder, and its undo
// (INVARIANTS.md I-47).

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { markMailOpened, openMail, syncMailNow } from "../../lib/ipc";
import {
  copyingNow,
  filingFolders,
  gmailApiOff,
  guessWords,
  leftOutWords,
  statusLine,
} from "../../lib/mail";
import { allNodes, flat, folderNodes, sameScope, stillComing } from "../../lib/mailFolders";
import {
  ALL_FOLDERS,
  foldersEntry,
  inboxEntry,
  leftOutEntry,
  useMailPrefs,
} from "../../lib/mailPrefs";
import { GOOGLE_PAGES } from "../../lib/providerPages";
import type { MailAccount, MailFolder, MailRow, MailScope, OpenedMail } from "../../lib/types";
import { useTheme } from "../../theme";
import { sourceColors } from "../../theme/sourcePalette";
import { Button, Callout, Explain, Input, Progress, Skeleton } from "../ui";
import { FolderPick } from "./FolderPick";
import { MailBoxes } from "./MailBoxes";
import { MailList } from "./MailList";
import { MailReader } from "./MailReader";
import { SortRead } from "./SortRead";
import { TurnOnFiling } from "./TurnOnFiling";
import { useFiling } from "./useFiling";
import { useMailData } from "./useMailData";

const INBOXES: MailScope = { kind: "inboxes" };
/** Whether a list is one account's, so that its rows needn't say whose they are. */
const ofOneAccount = (scope: MailScope) =>
  scope.kind === "folder" || (scope.kind === "flagged" && scope.source_id !== undefined);
/** Long enough that a word typed at speed is one search. */
const SEARCH_DELAY_MS = 200;

/** The folders a mail can be moved out of. */
const FILED_FROM: readonly MailFolder["role"][] = ["inbox", "archive", "all", "other"];

/** Which accounts have to be signed in to again, and why, by provider. */
const STUCK: { provider: MailAccount["provider"]; why: string }[] = [
  { provider: "icloud", why: "Apple needs a new app-specific password for" },
  { provider: "gmail", why: "PM is signed out of Gmail for" },
  { provider: "outlook", why: "PM is signed out of Outlook for" },
];

export function MailView({
  onLinkAccount,
}: {
  onLinkAccount: (provider: MailAccount["provider"]) => void;
}) {
  const prefs = useMailPrefs();
  const [scope, setScope] = useState<MailScope>(INBOXES);
  /** The one inbox being looked at: the column shows its folders alone. Null for all of them. */
  const [only, setOnly] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [words, setWords] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const searching = words !== "";
  const data = useMailData({
    // The search looks through every folder, whichever is open.
    scope: searching ? { kind: "everything" } : scope,
    words,
    unreadOnly,
  });
  const [openId, setOpenId] = useState<number | null>(null);
  const [opened, setOpened] = useState<OpenedMail | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [sorting, setSorting] = useState(false);
  const asked = useRef(0);
  const reader = useRef<HTMLElement>(null);

  useEffect(() => {
    const next = typed.trim();
    // Emptied, the list is back at once.
    const timer = window.setTimeout(() => setWords(next), next ? SEARCH_DELAY_MS : 0);
    return () => window.clearTimeout(timer);
  }, [typed]);

  const { system, accent, colorblind } = useTheme();
  const { accounts } = data;
  const filing = useFiling({ accounts, rows: data.rows, openId, reload: data.reload });
  const colors = useMemo(
    () =>
      sourceColors(
        (accounts ?? []).map((a) => a.source_id),
        system,
        accent,
        colorblind,
      ),
    [accounts, system, accent, colorblind],
  );

  // The entry being read can go: hidden, an inbox folded away, or its account removed. All inboxes
  // stays. Folders folded away under their address are still there.
  const gone =
    scope.kind !== "inboxes" &&
    accounts !== null &&
    (prefs.hidden.has(ALL_FOLDERS) ||
      !allNodes(accounts, prefs.hidden).some((n) => sameScope(n.scope, scope))) &&
    !accounts.some(
      (a) =>
        (!prefs.accountsClosed &&
          !prefs.hidden.has(inboxEntry(a)) &&
          a.folders.some(
            (f) => f.role === "inbox" && scope.kind === "folder" && f.id === scope.id,
          )) ||
        (!prefs.hidden.has(foldersEntry(a)) &&
          flat(folderNodes(a, prefs.hidden)).some((n) => sameScope(n.scope, scope))),
    );
  // One inbox is looked at only while it is in the column.
  const one = accounts?.find((a) => a.source_id === only);
  const oneGone =
    only !== null &&
    accounts !== null &&
    (!one || gone || prefs.accountsClosed || prefs.hidden.has(inboxEntry(one)));
  useEffect(() => {
    if (gone) setScope(INBOXES);
    if (oneGone) setOnly(null);
  }, [gone, oneGone]);

  const close = () => {
    asked.current++;
    setOpenId(null);
    setOpened(null);
    setOpenError(null);
    setSorting(false);
  };

  function pick(next: MailScope) {
    setTyped("");
    setWords("");
    setScope(next);
    if (next.kind === "inboxes") setOnly(null);
    // Picking a folder leaves the column as it is; picking an inbox shows that one's folders.
    if (next.kind === "folder") {
      const isInbox = (f: MailFolder) => f.id === next.id && f.role === "inbox";
      const account = accounts?.find((a) => a.folders.some(isInbox));
      if (account) setOnly(account.source_id);
    }
    filing.setNote(null);
    close();
  }

  async function open(id: number) {
    const n = ++asked.current;
    setSorting(false);
    setOpenId(id);
    setOpenError(null);
    setOpened((o) => (o?.mail.row.id === id ? o : null));
    reader.current?.scrollTo?.({ top: 0 });
    try {
      const mail = await openMail(id);
      if (n !== asked.current) return;
      setOpened(mail);
      data.patchRow(id, { unread: false });
      void data.reloadAccounts();
    } catch (e) {
      if (n === asked.current) setOpenError(String(e));
    }
  }

  async function markUnread(row: MailRow) {
    try {
      await markMailOpened(row.id, false);
      // Left open it would look read.
      close();
      data.patchRow(row.id, { unread: true });
      void data.reloadAccounts();
    } catch (e) {
      setOpenError(String(e));
    }
  }

  const accountOf = (sourceId: string) => accounts?.find((a) => a.source_id === sourceId);
  const placeOf = (row: MailRow): MailFolder | undefined =>
    accountOf(row.source_id)?.folders.find((f) => f.name === row.folder);

  /** The folder PM expects a mail in, unless it is there already. */
  function folderFor(row: MailRow) {
    const guess = filing.expected[row.id]?.guess;
    const here = placeOf(row);
    if (!guess || here?.role !== "inbox") return null;
    const folder = accountOf(row.source_id)?.folders.find((f) => f.id === guess.folder);
    return folder ? { id: folder.id, name: folder.name, why: guessWords(guess) } : null;
  }

  /** File one mail and, when it was the one being read, go on to the next. */
  function fileOne(row: MailRow, folder: { id: number; name: string }) {
    if (row.id === openId) {
      const at = shown?.findIndex((r) => r.id === row.id) ?? -1;
      const next = at < 0 ? undefined : (shown?.[at + 1] ?? shown?.[at - 1]);
      if (next) void open(next.id);
      else close();
    }
    // A Gmail mail can wear several labels: it leaves the one that is open.
    const from =
      !searching && scope.kind === "folder" && scope.id !== folder.id ? scope.id : undefined;
    void filing.file([{ id: row.id, folder: folder.id, from }], folder.name);
  }

  const status = accounts ? statusLine(accounts) : "";
  const reading = accounts?.some((a) => a.live.reading) === true;
  const stuck = accounts?.filter((a) => a.needs_reconnect) ?? [];
  const failed = accounts?.find((a) => !a.needs_reconnect && !a.live.reading && a.live.error);
  const leftOut =
    accounts?.filter((a) => a.live.left_out && !prefs.hidden.has(leftOutEntry(a))) ?? [];
  // The first copy of a big mailbox takes a while.
  const copying = copyingNow(accounts ?? []);
  const { leaving } = filing;
  const shown = useMemo(
    () => data.rows?.filter((r) => !leaving.has(r.id)) ?? null,
    [data.rows, leaving],
  );
  const rows = useDeferredValue(shown);
  const ready = filing.ready.filter((m) => !leaving.has(m.id));
  const openFolder =
    scope.kind === "folder"
      ? accounts?.flatMap((a) => a.folders).find((f) => f.id === scope.id)
      : undefined;

  const filingButtons = (row: MailRow) => {
    // What was sent stays with what was sent, and what was thrown away is only looked at.
    const account = accountOf(row.source_id);
    const role = placeOf(row)?.role;
    if (!account || (role && !FILED_FROM.includes(role))) return null;
    if (!account.can_file)
      return account.provider === "gmail" && !account.needs_reconnect ? (
        <TurnOnFiling key={account.source_id} account={account} />
      ) : null;
    const folder = folderFor(row);
    return (
      <div className="flex flex-wrap items-center gap-2" data-help="mail-file">
        {folder && (
          <Button
            size="sm"
            variant="primary"
            title={folder.why}
            className="max-w-full truncate"
            onClick={() => fileOne(row, folder)}
          >
            Move to {folder.name}
          </Button>
        )}
        <FolderPick
          key={row.id}
          label={folder ? "Other folder" : "Move to a folder"}
          folders={filingFolders(account).filter((f) => f.name !== row.folder)}
          likely={filing.expected[row.id]?.likely}
          onPick={(to) => fileOne(row, to)}
          onMake={(name) => filing.make(row.source_id, name)}
        />
      </div>
    );
  };

  const head = (
    <header className="pm-people-head flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-3">
      <div className="flex items-center gap-1.5" data-help="nav-mail">
        <h1 className="pm-h1 pm-people-title">Mail</h1>
        <Explain title="What does PM do with mail?">
          <p>
            PM copies your mail to this computer, encrypted, and never deletes or sends anything. A
            mail you open here stays unread there. A press on a folder moves the mail there, in your
            mailbox too, and marks it read if you read it here. For Gmail you turn that on first;
            Outlook is only read for now.
          </p>
        </Explain>
      </div>
      {accounts !== null && accounts.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <span role="status" className="text-xs text-ink3">
            {status}
          </span>
          <Button
            size="sm"
            variant="tertiary"
            disabled={reading}
            onClick={() => {
              setSyncError(null);
              syncMailNow().catch((e) => setSyncError(String(e)));
            }}
          >
            Check now
          </Button>
          {ready.length > 0 && (
            <Button
              size="sm"
              data-help="mail-sort"
              onClick={() => {
                close();
                filing.setNote(null);
                setSorting(true);
              }}
            >
              Sort {ready.length} read
            </Button>
          )}
          <div className="w-60" data-help="mail-list">
            <Input
              type="search"
              aria-label="Search all mail"
              placeholder="Search all mail"
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                close();
              }}
            />
          </div>
        </div>
      )}
    </header>
  );

  if (accounts === null || accounts.length === 0)
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col">
        {head}
        <div className="flex max-w-xl flex-col items-start gap-4 px-6 py-8">
          {data.accountsError !== null ? (
            <Callout>PM couldn&rsquo;t open your mail: {data.accountsError}</Callout>
          ) : accounts === null ? (
            <Skeleton className="h-7 w-full" />
          ) : (
            <>
              <h2 className="pm-h2">Read your mail here</h2>
              <p className="text-sm text-ink2">
                Every inbox in one list, copied to this computer and encrypted. PM learns which
                folder your mail goes to and moves it there when you say so. Outlook is only read
                for now.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" onClick={() => onLinkAccount("gmail")}>
                  Link Gmail
                </Button>
                <Button variant="primary" onClick={() => onLinkAccount("icloud")}>
                  Link iCloud Mail
                </Button>
                <Button variant="primary" onClick={() => onLinkAccount("outlook")}>
                  Link Outlook
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {head}
      {(stuck.length > 0 || leftOut.length > 0 || failed || syncError || data.accountsError) && (
        <div className="flex flex-col gap-2 border-b border-border px-6 py-2">
          {STUCK.map(({ provider, why }) => {
            const these = stuck.filter((a) => a.provider === provider);
            return (
              these.length > 0 && (
                <Callout key={provider}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {why} {these.map((a) => a.address).join(", ")}. The mail already here is kept.
                    </span>
                    <Button size="sm" onClick={() => onLinkAccount(provider)}>
                      Reconnect
                    </Button>
                  </div>
                </Callout>
              )
            );
          })}
          {failed && (
            <p className="text-xs text-ink3">
              {failed.address}: {failed.live.error}
              {gmailApiOff(failed.live.error) && (
                <>
                  {" "}
                  <a
                    href={GOOGLE_PAGES.gmailApi}
                    target="_blank"
                    rel="noreferrer"
                    className="text-accent-text underline hover:brightness-110"
                  >
                    Open the Gmail API
                  </a>
                </>
              )}
            </p>
          )}
          {leftOut.map((a) => (
            <p key={a.source_id} className="flex flex-wrap items-center gap-2 text-xs text-ink3">
              <span>
                {a.address}: {leftOutWords(a)}
              </span>
              <Button
                size="xs"
                variant="tertiary"
                onClick={() => prefs.setShown(leftOutEntry(a), false)}
              >
                Got it
              </Button>
            </p>
          ))}
          {(syncError ?? data.accountsError) && (
            <Callout>{syncError ?? data.accountsError}</Callout>
          )}
        </div>
      )}
      {copying && (
        <div className="flex items-center gap-3 border-b border-border px-6 py-1.5">
          <Progress
            value={copying.part}
            label="Copying your mail"
            valueText={copying.words}
            className="max-w-xs"
          />
          <span className="text-xs text-ink3">{copying.words}</span>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <aside className="pm-people-pane flex w-52 shrink-0 flex-col overflow-y-auto border-r border-border">
          <MailBoxes
            accounts={accounts}
            colors={colors}
            scope={searching ? null : scope}
            only={oneGone ? null : only}
            prefs={prefs}
            onPick={pick}
            onFold={prefs.setAccountsClosed}
            onFoldFolders={prefs.setFoldersClosed}
            onFoldOne={prefs.setFolderOpen}
            onShow={prefs.setShown}
          />
        </aside>
        <section
          aria-label={searching ? "Found mail" : "Mail"}
          className="pm-people-pane flex min-h-0 min-w-0 flex-1 basis-0 flex-col border-r border-border"
        >
          <div className="flex items-center justify-end border-b border-border px-3 py-1">
            <Button
              size="xs"
              variant={unreadOnly ? "secondary" : "tertiary"}
              aria-pressed={unreadOnly}
              onClick={() => {
                setUnreadOnly((on) => !on);
                close();
              }}
            >
              Unread only
            </Button>
          </div>
          {data.listError !== null ? (
            <Callout className="m-4">PM couldn&rsquo;t list your mail: {data.listError}</Callout>
          ) : rows === null ? (
            <div className="flex flex-col gap-3 p-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : rows.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-ink3">
              {searching
                ? "No mail has all of those words."
                : unreadOnly
                  ? "Nothing unread."
                  : !stillComing(scope, accounts)
                    ? "Nothing here."
                    : scope.kind === "inboxes"
                      ? "PM is copying your mail. The newest comes first."
                      : "Nothing here yet. PM is still copying your mail."}
            </p>
          ) : (
            <MailList
              rows={rows}
              accounts={accounts}
              colors={colors}
              openId={openId}
              withFolder={searching || scope.kind === "everything"}
              oneAccount={!searching && ofOneAccount(scope)}
              openLabel={searching ? null : (openFolder?.name ?? null)}
              more={data.more}
              loadingMore={data.loadingMore}
              now={new Date()}
              folderFor={folderFor}
              onFile={(row) => {
                const folder = folderFor(row);
                if (folder) fileOne(row, folder);
              }}
              onOpen={(row) => void open(row.id)}
              onMore={data.loadMore}
            />
          )}
        </section>
        <section
          ref={reader}
          aria-label="Message"
          aria-busy={openId !== null && opened === null && openError === null}
          className="pm-people-pane min-h-0 min-w-0 flex-[1.45] basis-0 overflow-y-auto"
        >
          {filing.note && (
            <p role="status" className="flex items-center gap-3 px-6 pt-4 text-sm text-ink2">
              {filing.note.text}
              {filing.note.press !== null && (
                <Button
                  size="sm"
                  variant="tertiary"
                  onClick={() => void filing.undo(filing.note!.press!)}
                >
                  Undo
                </Button>
              )}
            </p>
          )}
          {openError !== null && <Callout className="m-6">{openError}</Callout>}
          {sorting ? (
            <SortRead
              mails={ready}
              accounts={accounts}
              colors={colors}
              onMake={filing.make}
              onClose={() => setSorting(false)}
              onMove={(mails, folder) => {
                setSorting(false);
                void filing.file(mails, folder);
              }}
            />
          ) : opened ? (
            <MailReader
              key={opened.mail.row.id}
              opened={opened}
              account={accounts.find((a) => a.source_id === opened.mail.row.source_id)}
              color={colors.get(opened.mail.row.source_id) ?? "currentColor"}
              actions={filingButtons(opened.mail.row)}
              wordsOnly={prefs.wordsOnly}
              onWordsOnly={prefs.setWordsOnly}
              onUnread={() => void markUnread(opened.mail.row)}
              onRetry={() => void open(opened.mail.row.id)}
            />
          ) : openId !== null && openError === null ? (
            <div className="flex flex-col gap-3 p-6">
              <Skeleton className="h-7 w-2/3" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : (
            openError === null && <p className="p-6 text-sm text-ink3">Pick a mail to read it.</p>
          )}
        </section>
      </div>
    </div>
  );
}
