// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail tab (#1450): the inboxes, the list, and one mail. It reads PM's own encrypted copy. A mail
// opened here is remembered in PM only; what changes the mailbox is a press on a folder, and its undo.
// What is sent is what the person wrote, once they saw it whole and pressed Send (Composer.tsx;
// INVARIANTS.md I-47).

import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { refreshDescription, refreshTip } from "../../lib/calendarRefresh";
import {
  assistantState,
  deleteMailTag,
  mailForWords,
  makeMailTag,
  markMailOpened,
  openMail,
  putMailTag,
  putMailWaiting,
  renameMailTag,
  syncMailNow,
} from "../../lib/ipc";
import {
  archiveOf,
  copyingNow,
  filingFolders,
  gmailApiOff,
  guessWords,
  lastChecked,
  leftOutWords,
  partyWords,
  statusLine,
} from "../../lib/mail";
import {
  allNodes,
  flat,
  folderEnd,
  folderNodes,
  OWN_LISTS,
  sameScope,
  stillComing,
} from "../../lib/mailFolders";
import { hasOthers, startsFrom } from "../../lib/mailDraft";
import {
  between,
  mailLines,
  mailsOf,
  MOST_PICKED,
  pick as pickMails,
  unfold,
  without,
  type MailLine,
} from "../../lib/mailStacks";
import {
  ALL_FOLDERS,
  foldersEntry,
  inboxEntry,
  leftOutEntry,
  tagEntry,
  useMailPrefs,
} from "../../lib/mailPrefs";
import type { RuleForm } from "../../lib/mailRules";
import { movePart, moveWords } from "../../lib/mailTidy";
import { GOOGLE_PAGES } from "../../lib/providerPages";
import { IS_MAC } from "../../lib/setupGuide";
import type { MailListName } from "../../lib/targets";
import type {
  MailAccount,
  MailDraft,
  MailDraftKind,
  MailFolder,
  MailMove,
  MailParty,
  MailRow,
  MailScope,
  MailTag,
  OpenedMail,
} from "../../lib/types";
import { useTheme } from "../../theme";
import { sourceColors } from "../../theme/sourcePalette";
import {
  Button,
  Callout,
  cn,
  ConfirmDialog,
  Explain,
  IconButton,
  Input,
  Progress,
  Skeleton,
  Tooltip,
  VisuallyHidden,
} from "../ui";
import { ArchiveIcon, BinIcon, RefreshIcon, StackIcon } from "../ui/ActionIcons";
import { PANE_LAYER } from "../../lib/streamWindow";
import { isAnyDialogOpen } from "../../lib/useDialogLayer";
import { useUndoShortcut } from "../people/UndoStrip";
import { AssistantLeave } from "./AssistantLeave";
import { Composer } from "./Composer";
import { FolderPick } from "./FolderPick";
import { MailBoxes } from "./MailBoxes";
import { MailList } from "./MailList";
import { MailPicked } from "./MailPicked";
import { MailReader } from "./MailReader";
import { NotSent } from "./NotSent";
import { MailRules } from "./MailRules";
import { MailTalk } from "./MailTalk";
import { MailTidy } from "./MailTidy";
import { SortRead } from "./SortRead";
import { TagPick } from "./TagPick";
import { TurnOnFiling } from "./TurnOnFiling";
import { asksForEach } from "./allowMail";
import { useDrafts } from "./useDrafts";
import { useFiling } from "./useFiling";
import { useMailData } from "./useMailData";
import { useTidying } from "./useTidying";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

const INBOXES: MailScope = { kind: "inboxes" };
/** Whether a list is one account's, so that its rows needn't say whose they are. */
const ofOneAccount = (scope: MailScope) =>
  scope.kind === "folder" || (scope.kind === "flagged" && scope.source_id !== undefined);
/** Long enough that a word typed at speed is one search. */
const SEARCH_DELAY_MS = 200;
/** How long the mail that was open stays while the next one comes. PM has most mails at once: an empty pane
 *  in between is a flash. Longer, and it would look like the mail that was pressed. */
const KEEP_MS = 400;

/** The folders a mail can be moved out of. */
const FILED_FROM: readonly MailFolder["role"][] = ["inbox", "archive", "all", "other"];

const tagWords = (name: string, n: number, on: boolean) =>
  on
    ? sayCount(n, "Tagged {name}.", "Tagged {n} mails {name}.", { name })
    : sayCount(n, "Took {name} off.", "Took {name} off {n} mails.", { name });

const UNDO_KEY = IS_MAC ? "⌘Z" : "Ctrl+Z";

/** Which accounts have to be signed in to again, and why, by provider. */
const STUCK: { provider: MailAccount["provider"]; why: string }[] = [
  { provider: "icloud", why: say("Apple needs a new app-specific password for") },
  { provider: "gmail", why: say("PM is signed out of Gmail for") },
  { provider: "outlook", why: say("PM is signed out of Outlook for") },
  { provider: "server", why: say("The mail server didn’t take the password of") },
];

export function MailView({
  ask = null,
  onAsked,
  show = null,
  onShown,
  onLinkAccount,
}: {
  /** A mail the Focus box was asked for, in the person's words. */
  ask?: string | null;
  /** The Mail tab has taken it. */
  onAsked?: () => void;
  /** A mail or a list to open, from a link somewhere else in PM. */
  show?: number | MailListName | null;
  onShown?: () => void;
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
    stacked: prefs.stacked,
  });
  const [openId, setOpenId] = useState<number | null>(null);
  const [opened, setOpened] = useState<OpenedMail | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [sorting, setSorting] = useState(false);
  /** The conversation the open mail is in, kept while the next mail of it loads. */
  const [talk, setTalk] = useState<readonly MailRow[]>([]);
  /** The mails that are picked in the list, and the one the last press picked or let go of. */
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const lastPicked = useRef<number | null>(null);
  /** The conversations whose mails are shown one by one: a mail of each. */
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(new Set());
  const [deleting, setDeleting] = useState<MailTag | null>(null);
  /** The rules are open: the list, or a new one to begin with. */
  const [ruling, setRuling] = useState<boolean | RuleForm>(false);
  const [tidying, setTidying] = useState(false);
  const [helps, setHelps] = useState(false);
  /** Whom a line from the Focus box may mean. */
  const [whom, setWhom] = useState<{ words: string; people: MailParty[] } | null>(null);
  const asked = useRef(0);
  const tagsNow = useRef<readonly MailTag[]>([]);
  tagsNow.current = data.lists?.tags ?? [];
  const reader = useRef<HTMLElement>(null);
  const checkedId = useId();

  useEffect(() => {
    const next = typed.trim();
    // Emptied, the list is back at once.
    const timer = window.setTimeout(() => setWords(next), next ? SEARCH_DELAY_MS : 0);
    return () => window.clearTimeout(timer);
  }, [typed]);

  const { system, accent, colorblind } = useTheme();
  const { accounts } = data;
  const every = useMemo(() => data.rows?.flatMap(mailsOf) ?? null, [data.rows]);
  const filing = useFiling({ accounts, rows: every, openId, reload: data.reload });
  const writing = useDrafts();
  const tidy = useTidying(accounts);
  useUndoShortcut(() => {
    void filing.undo();
    return true;
  });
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
    !OWN_LISTS.some((l) => !prefs.hidden.has(l.entry) && sameScope(l.scope, scope)) &&
    // A tag that is deleted, or hidden. Not one PM hasn't read yet.
    !(
      scope.kind === "tag" &&
      !prefs.hidden.has(tagEntry(scope)) &&
      (data.lists === null || data.lists.tags.some((t) => t.id === scope.id))
    ) &&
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
    setWhom(null);
    setOpenId(null);
    setOpened(null);
    setOpenError(null);
    setSorting(false);
  };

  function pick(next: MailScope) {
    setTyped("");
    setWords("");
    setScope(next);
    // All inboxes, PM's own lists and the tags are of every account.
    if (["inboxes", "waiting", "newsletters", "tag"].includes(next.kind)) setOnly(null);
    // Picking a folder leaves the column as it is; picking an inbox shows that one's folders.
    if (next.kind === "folder") {
      const isInbox = (f: MailFolder) => f.id === next.id && f.role === "inbox";
      const account = accounts?.find((a) => a.folders.some(isInbox));
      if (account) setOnly(account.source_id);
    }
    filing.setNote(null);
    pickNone();
    close();
  }

  function pickNone() {
    setPicked(new Set());
    lastPicked.current = null;
  }

  /** Pick a row of the list or let go of it; with `range` everything from the last one to it. */
  function pickLine(line: MailLine, range: boolean) {
    const from = range ? lastPicked.current : null;
    const ids = from === null ? [] : between(lines, from, line.mail.id);
    setPicked(
      ids.length > 0
        ? pickMails(picked, ids, true)
        : pickMails(
            picked,
            line.stack.map((m) => m.id),
          ),
    );
    lastPicked.current = line.mail.id;
  }

  /** Open a mail. One being written waits in the list, but for the one that is about this mail. */
  async function open(id: number) {
    const n = ++asked.current;
    if (writing.open?.about !== id) writing.show(null);
    setSorting(false);
    setOpenId(id);
    setOpenError(null);
    const emptied = () => setOpened((o) => (o?.mail.row.id === id ? o : null));
    const slow = window.setTimeout(() => n === asked.current && emptied(), KEEP_MS);
    try {
      const mail = await openMail(id);
      if (n !== asked.current) return;
      reader.current?.scrollTo?.({ top: 0 });
      setOpened(mail);
      setTalk(mail.talk ?? []);
      // A conversation that is one row is read as one, as in Gmail.
      const also = standsFor(id).flatMap((m) => (m.unread && m.id !== id ? [m.id] : []));
      if (also.length > 0) await markMailOpened(also, true);
      data.patch([id, ...also], { unread: false });
      void data.reloadAccounts();
    } catch (e) {
      if (n !== asked.current) return;
      emptied();
      setOpenError(String(e));
    } finally {
      window.clearTimeout(slow);
    }
  }

  function write(
    kind: MailDraftKind,
    about?: number,
    given: { to?: MailParty[]; words?: string } = {},
  ) {
    setSorting(false);
    setWhom(null);
    filing.setNote(null);
    reader.current?.scrollTo?.({ top: 0 });
    const from = about === undefined ? startsFrom(accounts ?? [], only)?.source_id : undefined;
    void writing.start({ kind, about, sourceId: from, ...given });
  }

  // What the Focus box was asked for, once the accounts are here: whom it is to, and then the draft.
  const taken = useRef<string | null>(null);
  const linked = accounts !== null && accounts.length > 0;
  useEffect(() => {
    if (ask === null) taken.current = null;
    if (ask === null || !linked || taken.current === ask) return;
    const words = (taken.current = ask);
    mailForWords(words)
      .then(({ about, to, pick: people }) => {
        close();
        writing.show(null);
        if (about !== null) {
          void open(about);
          write("reply", about, { words });
        } else if (people.length > 0) setWhom({ words, people });
        else write("new", undefined, { to, words });
      })
      .catch((e) => setOpenError(String(e)))
      .finally(() => onAsked?.());
  });
  function leadTo(id: number) {
    setWhom(null);
    writing.show(null);
    void open(id);
  }
  const ledTo = useRef<number | MailListName | null>(null);
  useEffect(() => {
    if (show === null) ledTo.current = null;
    if (show === null || !linked || ledTo.current === show) return;
    ledTo.current = show;
    if (typeof show === "number") leadTo(show);
    else pick(show === "new" ? INBOXES : { kind: "waiting", list: show });
    onShown?.();
  });
  useEffect(() => {
    assistantState().then(
      (s) => setHelps(s.on),
      () => {},
    );
  }, []);

  /** Go on with one from the list, over the mail it is about. */
  function goOn(draft: MailDraft) {
    close();
    filing.setNote(null);
    if (draft.about !== null) void open(draft.about);
    writing.show(draft);
  }

  async function markUnread(row: MailRow) {
    try {
      await markMailOpened([row.id], false);
      // Left open it would look read.
      close();
      data.patch([row.id], { unread: true });
      void data.reloadAccounts();
    } catch (e) {
      setOpenError(String(e));
    }
  }

  const folderCalled = (id: number) =>
    accounts?.flatMap((a) => a.folders).find((f) => f.id === id)?.name ?? say("its folder");
  const accountOf = (sourceId: string) => accounts?.find((a) => a.source_id === sourceId);
  const placeOf = (row: MailRow): MailFolder | undefined =>
    accountOf(row.source_id)?.folders.find((f) => f.name === row.folder);

  /** The folder PM expects a mail in, unless it is there already. */
  function folderFor(row: MailRow) {
    const guess = filing.expected[row.id]?.guess;
    const here = placeOf(row);
    if (!guess || here?.role !== "inbox") return null;
    const folder = accountOf(row.source_id)?.folders.find((f) => f.id === guess.folder);
    if (!folder) return null;
    const why = guessWords(guess);
    const { id, name } = folder;
    // A button has room for the end of a nested name only.
    return { id, name, title: folderEnd(name) === name ? why : `${name}. ${why}` };
  }

  /** The label a mail is taken out of. A Gmail mail can wear several: it leaves the one that is open. */
  function leaves(row: MailRow, to: MailFolder["id"]): number | undefined {
    if (!searching && scope.kind === "folder" && openFolder?.role !== "all")
      return scope.id === to ? undefined : scope.id;
    // Back to the inbox from where no label is open: out of the only one it can have been put in.
    const folders = accountOf(row.source_id)?.folders ?? [];
    if (folders.find((f) => f.id === to)?.role !== "inbox" || row.labels.length !== 1)
      return undefined;
    return folders.find((f) => f.role === "other" && f.name === row.labels[0])?.id;
  }

  /** The mails a mail of the list stands for: all of a conversation that is one row. */
  const standsFor = (id: number): readonly MailRow[] =>
    lines.find((l) => l.mail.id === id)?.stack ?? [];
  /** The same of the mail that is open, which needn't be in the list. */
  const allOf = (row: MailRow): readonly MailRow[] => {
    const stack = standsFor(row.id);
    return stack.length > 1 ? stack : [row];
  };

  /** When the mail that leaves the list is the one being read, go on to the next that stays. */
  function goOnFrom(leaving: readonly MailRow[]) {
    const ids = new Set(leaving.map((m) => m.id));
    if (openId === null || !ids.has(openId)) return;
    const at = lines.findIndex((l) => l.stack.some((m) => m.id === openId));
    const stays = (l: MailLine) => l.stack.find((m) => !ids.has(m.id));
    const next =
      at < 0
        ? undefined
        : [...lines.slice(at), ...lines.slice(0, at).reverse()].map(stays).find((m) => m);
    if (next) void open(next.id);
    else close();
  }

  /** Off the waiting list that is open, until a newer mail comes. */
  async function settle(row: MailRow) {
    try {
      await putMailWaiting(row.id, false);
      goOnFrom(allOf(row));
      filing.could(say("Off the list until a newer mail comes."), () =>
        putMailWaiting(row.id, true),
      );
      void data.reload();
    } catch (e) {
      setOpenError(String(e));
    }
  }

  /** Put a tag on mails, or take it off: at once here, and back again if PM can't keep it. */
  async function putTag(mails: readonly MailRow[], tag: MailTag, on: boolean) {
    // Those that are that way already stay so when it goes back.
    const ids = mails.filter((m) => m.tags.some((t) => t.id === tag.id) !== on).map((m) => m.id);
    if (ids.length === 0) return;
    const show = (put: MailTag | null) => {
      const change = (tags: MailTag[]) => {
        const rest = tags.filter((t) => t.id !== tag.id);
        return put ? [...rest, put].sort((a, b) => a.name.localeCompare(b.name)) : rest;
      };
      setOpened((o) =>
        o && ids.includes(o.mail.row.id)
          ? { ...o, mail: { ...o.mail, row: { ...o.mail.row, tags: change(o.mail.row.tags) } } }
          : o,
      );
      data.patch(ids, (r) => ({ tags: change(r.tags) }));
    };
    show(on ? tag : null);
    try {
      await putMailTag(ids, tag.id, on);
      filing.could(tagWords(tag.name, ids.length, on), async () => {
        await putMailTag(ids, tag.id, !on);
        // By then the tag can have another name, or be gone.
        show(on ? null : (tagsNow.current.find((t) => t.id === tag.id) ?? null));
      });
      if (scope.kind === "tag") void data.reload();
      else void data.reloadAccounts();
    } catch (e) {
      show(on ? null : tag);
      setOpenError(String(e));
    }
  }

  /** Rename or delete a tag, and show it everywhere it stands. */
  async function changeTag(change: Promise<void>) {
    try {
      await change;
      if (openId !== null) void open(openId);
      await data.reload();
    } catch (e) {
      setOpenError(String(e));
    }
  }

  /** Whether a mail lies where it can be moved from. What was sent stays with what was sent, and what was
   *  thrown away is only looked at. */
  function movable(row: MailRow) {
    const role = placeOf(row)?.role;
    return !role || FILED_FROM.includes(role);
  }

  /** File mails in one folder. Of a conversation, those that aren't there and can be moved. */
  function fileIn(rows: readonly MailRow[], folder: { id: number; name: string }) {
    const mails = rows.filter((r) => movable(r) && r.folder !== folder.name);
    goOnFrom(rows);
    pickNone();
    void filing.file(
      mails.map((r) => ({ id: r.id, folder: folder.id, from: leaves(r, folder.id) })),
      folder.name,
    );
  }

  /** Out of the inbox, each into the archive of its own account. */
  function archive(rows: readonly MailRow[]) {
    const mails = rows.flatMap((r) => {
      const to = placeOf(r)?.role === "inbox" ? archiveOf(accountOf(r.source_id)) : undefined;
      return to ? [{ id: r.id, folder: to.id }] : [];
    });
    goOnFrom(rows);
    pickNone();
    void filing.file(mails, null, true);
  }

  /** Whether PM can put a mail in the bin of its account. Not spam, which the provider clears away itself,
   *  nor a draft: its own app may have it open. */
  function binnable(row: MailRow) {
    const account = accountOf(row.source_id);
    const role = placeOf(row)?.role;
    return account?.can_file === true && !["trash", "junk", "drafts"].includes(role ?? "");
  }

  /** Into the bin, each into that of its own account. */
  function putInBin(rows: readonly MailRow[]) {
    goOnFrom(rows);
    pickNone();
    void filing.bin(rows.filter(binnable).map((r) => r.id));
  }

  /** Mark the picked mails read, or unread. */
  async function mark(rows: readonly MailRow[], read: boolean) {
    const these = rows.filter((r) => r.unread === read);
    const ids = these.map((r) => r.id);
    const told = these.every((r) => accountOf(r.source_id)?.can_mark);
    pickNone();
    try {
      await markMailOpened(ids, read);
      // Left open it would look read.
      if (!read && openId !== null && ids.includes(openId)) close();
      data.patch(ids, { unread: !read });
      filing.could(
        read
          ? told
            ? say("Marked {n} read.", { n: ids.length })
            : say("Marked {n} read, some only in PM: it may not change that mailbox.", {
                n: ids.length,
              })
          : told
            ? say("Marked {n} unread.", { n: ids.length })
            : say("Marked {n} unread, some only in PM: it may not change that mailbox.", {
                n: ids.length,
              }),
        () => markMailOpened(ids, !read),
      );
      void data.reload();
    } catch (e) {
      filing.setNote({ text: String(e), trouble: true });
    }
  }

  /** The mail that was pressed isn't the one in the pane yet. */
  const coming = openId !== null && opened?.mail.row.id !== openId && openError === null;
  const status = accounts ? statusLine(accounts) : "";
  const checking =
    accounts?.some((a) => a.live.reading && !a.live.more && !a.live.copying) === true;
  const checkedAt = lastChecked(accounts ?? []);
  const stuck = accounts?.filter((a) => a.needs_reconnect) ?? [];
  // Asked once for each account, one at a time, and in the mail being written where one is.
  const toAsk =
    helps && writing.open === null
      ? accounts?.find((a) => a.assistant === null && !a.needs_reconnect)
      : undefined;
  const failed = accounts?.find((a) => !a.needs_reconnect && !a.live.reading && a.live.error);
  const leftOut =
    accounts?.filter((a) => a.live.left_out && !prefs.hidden.has(leftOutEntry(a))) ?? [];
  // The first copy of a big mailbox takes a while.
  const copying = copyingNow(accounts ?? []);
  const { leaving } = filing;
  const shown = useMemo(() => data.rows && without(data.rows, leaving), [data.rows, leaving]);
  const lines = useMemo(() => mailLines(shown ?? [], unfolded), [shown, unfolded]);
  const drawn = useDeferredValue(shown && lines);
  const onScreen = useMemo(() => shown?.flatMap(mailsOf) ?? [], [shown]);
  const chosen = onScreen.filter((m) => picked.has(m.id));
  const picks = chosen.length > 0;
  useEffect(() => {
    if (!picks) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || isAnyDialogOpen()) return;
      setPicked(new Set());
      lastPicked.current = null;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picks]);
  const listed = (id: number) => onScreen.some((r) => r.id === id);
  const ready = filing.ready.filter((m) => !leaving.has(m.id));
  const tidiable = accounts?.filter((a) => a.can_file && !a.needs_reconnect) ?? [];
  const tidyWords = (move: MailMove) =>
    say("{name}: {text}", {
      name: move.name,
      text: moveWords(move, folderEnd(folderCalled(move.folder))),
    });
  const openFolder =
    scope.kind === "folder"
      ? accounts?.flatMap((a) => a.folders).find((f) => f.id === scope.id)
      : undefined;

  const filingButtons = (row: MailRow) => {
    const account = accountOf(row.source_id);
    const role = placeOf(row)?.role;
    if (!account) return null;
    // A conversation that is one row goes as one, and the buttons say so.
    const all = allOf(row);
    const many = all.length > 1 ? `${all.length} ` : "";
    const toBin = binnable(row) && (
      <IconButton
        data-help="mail-delete"
        label={many ? say("Delete all {many}", { many: many.trim() }) : say("Delete")}
        title={
          many
            ? say("Delete all {many}: into this account’s bin", { many: many.trim() })
            : say("Delete: into this account’s bin")
        }
        onClick={() => putInBin(all)}
      >
        <BinIcon />
      </IconButton>
    );
    // What was sent stays there, or goes in the bin.
    if (!movable(row)) return toBin;
    if (!account.can_file)
      return asksForEach(account) && !account.needs_reconnect ? (
        <TurnOnFiling key={account.source_id} account={account} />
      ) : null;
    const folder = folderFor(row);
    const inbox = account.folders.find((f) => f.role === "inbox");
    const inInbox = role === "inbox";
    const away = archiveOf(account);
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-help="mail-file">
        {inInbox && away && (
          <IconButton
            label={many ? say("Archive all {many}", { many: many.trim() }) : say("Archive")}
            title={
              away.role === "all"
                ? many
                  ? say("Archive all {many}: out of the inbox. It stays in All mail.", {
                      many: many.trim(),
                    })
                  : say("Archive: out of the inbox. It stays in All mail.")
                : many
                  ? say("Archive all {many}: out of the inbox, into {name}.", {
                      many: many.trim(),
                      name: away.name,
                    })
                  : say("Archive: out of the inbox, into {name}.", { name: away.name })
            }
            onClick={() => archive(all)}
          >
            <ArchiveIcon />
          </IconButton>
        )}
        {toBin}
        {folder && (
          <Button
            size="xs"
            variant="primary"
            title={folder.title}
            aria-label={say("Move {many}to {name}", { many, name: folder.name })}
            className="max-w-[14rem] truncate"
            onClick={() => fileIn(all, folder)}
          >
            {say("Move {many}to {name}", { many, name: folderEnd(folder.name) })}
          </Button>
        )}
        {!inInbox && inbox && (
          <Button size="xs" onClick={() => fileIn(all, inbox)}>
            {say("Move {many}to inbox", { many })}
          </Button>
        )}
        <FolderPick
          key={row.id}
          size="xs"
          label={folder ? say("Other folder") : say("Move {many}to a folder", { many })}
          folders={[...(inInbox || !inbox ? [] : [inbox]), ...filingFolders(account)].filter(
            (f) => f.name !== row.folder,
          )}
          likely={filing.expected[row.id]?.likely}
          onPick={(to) => fileIn(all, to)}
          onMake={(name) => filing.make(row.source_id, name)}
        />
      </div>
    );
  };

  const head = (
    <header className="pm-people-head flex items-start gap-3 border-b border-border px-6 py-3">
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5" data-help="nav-mail">
          <h1 className="pm-h1 pm-people-title">{say("Mail")}</h1>
          <Explain title={say("What does PM do with mail?")}>
            <p>
              {say(
                "PM copies your mail to this computer, encrypted. A mail you open or mark unread here is read or unread in your mailbox too. A press on a folder moves the mail there, in your mailbox too. So does a rule you made, or a group you say yes to in Tidy up. Delete puts a mail in that account’s own bin, and PM never empties a bin. For Gmail and Outlook you turn all that on first.",
              )}
            </p>
            <p>
              {say(
                "PM sends only what you write, once you have seen all of it and everybody who gets it, and pressed Send. You turn that on for each account.",
              )}
            </p>
          </Explain>
        </div>
        {accounts !== null && accounts.length > 0 && (
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <span role="status" className="text-xs text-ink3">
              {status}
            </span>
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
                {say("Sort {n} read", { n: ready.length })}
              </Button>
            )}
            <NotSent drafts={writing.drafts} onOpen={goOn} />
            {tidiable.length > 0 && (
              <Button
                size="sm"
                variant="tertiary"
                data-help="mail-tidy"
                onClick={() => setTidying(true)}
              >
                {say("Tidy up")}
              </Button>
            )}
            <Button
              size="sm"
              variant="tertiary"
              data-help="mail-rules"
              onClick={() => setRuling(true)}
            >
              {say("Rules")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              data-help="mail-write"
              disabled={writing.starting !== null}
              onClick={() => {
                close();
                write("new");
              }}
            >
              {say("New mail")}
            </Button>
            <div className="w-60" data-help="mail-list">
              <Input
                type="search"
                aria-label={say("Search all mail")}
                placeholder={say("Search all mail")}
                value={typed}
                onChange={(e) => {
                  setTyped(e.target.value);
                  pickNone();
                  close();
                }}
              />
            </div>
          </div>
        )}
      </div>
      {/* The Calendar's Refresh, in the same corner: the controls beside it wrap without moving it.
          Not `disabled` while it runs, as that would drop the keyboard's focus. A press while old
          mail is being copied still asks for the new. */}
      {accounts !== null && accounts.length > 0 && (
        <div className="flex min-h-9 items-center" data-help="mail-refresh">
          <Tooltip label={refreshTip(checkedAt, checking)} placement="below">
            <Button
              variant="tertiary"
              size="bar"
              aria-label={say("Refresh")}
              aria-describedby={checkedId}
              aria-busy={checking || undefined}
              aria-disabled={checking || undefined}
              className="aria-busy:cursor-progress"
              onClick={() => {
                if (checking) return;
                setSyncError(null);
                syncMailNow().catch((e) => setSyncError(String(e)));
              }}
            >
              <RefreshIcon spinning={checking} />
            </Button>
          </Tooltip>
          <VisuallyHidden id={checkedId}>{refreshDescription(checkedAt, checking)}</VisuallyHidden>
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
            <Callout>
              {say("PM couldn’t open your mail: {accountsError}", {
                accountsError: data.accountsError,
              })}
            </Callout>
          ) : accounts === null ? (
            <Skeleton className="h-7 w-full" />
          ) : (
            <>
              <h2 className="pm-h2">{say("Read your mail here")}</h2>
              <p className="text-sm text-ink2">
                {say(
                  "Every inbox in one list, copied to this computer and encrypted. PM learns which folder your mail goes to and moves it there when you say so. Write and answer mail here too.",
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" onClick={() => onLinkAccount("gmail")}>
                  {say("Link Gmail")}
                </Button>
                <Button variant="primary" onClick={() => onLinkAccount("icloud")}>
                  {say("Link iCloud Mail")}
                </Button>
                <Button variant="primary" onClick={() => onLinkAccount("outlook")}>
                  {say("Link Outlook")}
                </Button>
                <Button onClick={() => onLinkAccount("server")}>{say("Another provider")}</Button>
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
                      {say("{why} {join}. The mail already here is kept.", {
                        why,
                        join: sayCommas(these.map((a) => a.address)),
                      })}
                    </span>
                    <Button size="sm" onClick={() => onLinkAccount(provider)}>
                      {say("Reconnect")}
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
                    {say("Open the Gmail API")}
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
                {say("Got it")}
              </Button>
            </p>
          ))}
          {(syncError ?? data.accountsError) && (
            <Callout>{syncError ?? data.accountsError}</Callout>
          )}
        </div>
      )}
      {toAsk && (
        <div className="border-b border-border px-6 py-2">
          <AssistantLeave key={toAsk.source_id} account={toAsk} />
        </div>
      )}
      {copying && (
        <div className="flex items-center gap-3 border-b border-border px-6 py-1.5">
          <Progress
            value={copying.part}
            label={say("Copying your mail")}
            valueText={copying.words}
            className="max-w-xs"
          />
          <span className="text-xs text-ink3">{copying.words}</span>
        </div>
      )}
      {tidy.now && (
        <div className="flex items-center gap-3 border-b border-border px-6 py-1.5">
          <Progress
            value={movePart(tidy.now)}
            label={say("Tidying up")}
            valueText={tidyWords(tidy.now)}
            className="max-w-xs"
          />
          <button
            type="button"
            className="text-xs text-ink3 underline hover:text-ink2"
            onClick={() => setTidying(true)}
          >
            {tidyWords(tidy.now)}
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <aside
          className={cn(
            "pm-people-pane pm-mail-pane flex w-52 shrink-0 flex-col overflow-y-auto border-r border-border",
            PANE_LAYER,
          )}
        >
          <MailBoxes
            accounts={accounts}
            colors={colors}
            lists={data.lists}
            scope={searching ? null : scope}
            only={oneGone ? null : only}
            prefs={prefs}
            onPick={pick}
            onFold={prefs.setAccountsClosed}
            onFoldFolders={prefs.setFoldersClosed}
            onFoldOne={prefs.setFolderOpen}
            onShow={prefs.setShown}
            onRenameTag={(tag, name) => void changeTag(renameMailTag(tag.id, name))}
            onDeleteTag={setDeleting}
          />
        </aside>
        <section
          aria-label={searching ? say("Found mail") : say("Mail")}
          className="pm-people-pane pm-mail-pane flex min-h-0 min-w-0 flex-1 basis-0 flex-col border-r border-border"
        >
          {/* One line, always there, so that nothing moves when it has something to say. */}
          <div className="flex min-h-9 items-center gap-2 border-b border-border px-3 py-1">
            {picks ? (
              <MailPicked
                mails={chosen}
                accounts={accounts}
                tags={data.lists?.tags ?? []}
                expected={filing.expected}
                roleOf={(m) => placeOf(m)?.role}
                movable={movable}
                onAll={
                  chosen.length < Math.min(onScreen.length, MOST_PICKED)
                    ? () =>
                        setPicked(
                          pickMails(
                            picked,
                            onScreen.map((m) => m.id),
                            true,
                          ),
                        )
                    : undefined
                }
                onNone={pickNone}
                onArchive={() => archive(chosen)}
                binnable={binnable}
                onBin={() => putInBin(chosen)}
                onMove={(folder) => fileIn(chosen, folder)}
                onMakeFolder={filing.make}
                onTag={(tag, on) => void putTag(chosen, tag, on)}
                onMakeTag={async (name) => (await makeMailTag(name)).id}
                onRead={(read) => void mark(chosen, read)}
                undo={
                  filing.note?.undo
                    ? { of: filing.note.text, key: UNDO_KEY, press: () => void filing.undo() }
                    : undefined
                }
              />
            ) : (
              <>
                <div className="flex min-w-0 flex-1 items-center gap-1 text-xs text-ink2">
                  {filing.note && (
                    <>
                      <p
                        role="status"
                        title={filing.note.title ?? filing.note.text}
                        className={filing.note.trouble ? "min-w-0 break-words" : "min-w-0 truncate"}
                      >
                        {filing.note.text}
                      </p>
                      {filing.note.undo && (
                        <Button
                          size="xs"
                          variant="tertiary"
                          title={say("Undo ({undokey})", { undokey: UNDO_KEY })}
                          aria-keyshortcuts="Control+Z Meta+Z"
                          className="shrink-0 underline"
                          onClick={() => void filing.undo()}
                        >
                          {say("Undo")}
                        </Button>
                      )}
                    </>
                  )}
                </div>
                <IconButton
                  label={say("Stack conversations")}
                  title={
                    prefs.stacked
                      ? say("One row for each mail")
                      : say("One row for each conversation")
                  }
                  data-help="mail-stack"
                  aria-pressed={prefs.stacked}
                  variant={prefs.stacked ? "pressed" : "ghost"}
                  onClick={() => {
                    prefs.setStacked(!prefs.stacked);
                    setUnfolded(new Set());
                  }}
                >
                  <StackIcon />
                </IconButton>
                <Button
                  size="xs"
                  variant={unreadOnly ? "secondary" : "tertiary"}
                  aria-pressed={unreadOnly}
                  className="shrink-0"
                  onClick={() => {
                    setUnreadOnly((on) => !on);
                    pickNone();
                    close();
                  }}
                >
                  {say("Unread only")}
                </Button>
              </>
            )}
          </div>
          {data.listError !== null ? (
            <Callout className="m-4">
              {say("PM couldn’t list your mail: {listError}", { listError: data.listError })}
            </Callout>
          ) : drawn === null ? (
            <div className="flex flex-col gap-3 p-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : drawn.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-ink3">
              {searching
                ? say("No mail has all of those words.")
                : unreadOnly
                  ? say("Nothing unread.")
                  : !stillComing(scope, accounts) &&
                      !(scope.kind === "waiting" && data.lists?.coming)
                    ? scope.kind !== "waiting"
                      ? say("Nothing here.")
                      : scope.list === "you"
                        ? say("Nobody waits for you.")
                        : say("You wait for nobody.")
                    : scope.kind === "inboxes"
                      ? say("PM is copying your mail. The newest comes first.")
                      : say("Nothing here yet. PM is still copying your mail.")}
            </p>
          ) : (
            <MailList
              lines={drawn}
              accounts={accounts}
              colors={colors}
              openId={openId}
              withFolder={searching || ["everything", "newsletters", "tag"].includes(scope.kind)}
              oneAccount={!searching && ofOneAccount(scope)}
              openLabel={searching ? null : (openFolder?.name ?? null)}
              openTag={!searching && scope.kind === "tag" ? scope.id : null}
              more={data.more}
              loadingMore={data.loadingMore}
              now={new Date()}
              folderFor={folderFor}
              onFile={(line) => {
                const folder = folderFor(line.mail);
                if (folder) fileIn(line.stack, folder);
              }}
              onOpen={(line) => void open(line.mail.id)}
              picked={picked}
              onPick={pickLine}
              onUnfold={({ mail, open }) => {
                const row = shown?.find((r) => r.id === mail.id);
                if (row) setUnfolded((was) => unfold(was, row, !open));
              }}
              onMore={data.loadMore}
            />
          )}
        </section>
        <section
          ref={reader}
          aria-label={say("Message")}
          aria-busy={coming}
          className={cn(
            "pm-people-pane pm-mail-pane min-h-0 min-w-0 flex-[1.45] basis-0 overflow-y-auto",
            PANE_LAYER,
          )}
        >
          {openError !== null && <Callout className="m-6">{openError}</Callout>}
          {writing.error !== null && <Callout className="m-6">{writing.error}</Callout>}
          {writing.starting !== null && (
            <p role="status" className="px-6 pt-4 text-sm text-ink3">
              {say("Getting it ready…")}
            </p>
          )}
          {whom && (
            <div
              role="group"
              aria-label={say("Who do you mean?")}
              className="flex flex-col gap-2 p-6"
            >
              <p role="status" className="text-sm text-ink2">
                {say("Who do you mean?")}
              </p>
              <div className="flex flex-wrap gap-2">
                {whom.people.map((p) => (
                  <Button
                    key={p.address}
                    size="sm"
                    className="max-w-full break-all text-left whitespace-normal"
                    onClick={() => write("new", undefined, { to: [p], words: whom.words })}
                  >
                    {partyWords(p)}
                  </Button>
                ))}
                <Button
                  size="sm"
                  variant="tertiary"
                  onClick={() => write("new", undefined, { words: whom.words })}
                >
                  {say("Somebody else")}
                </Button>
              </div>
            </div>
          )}
          {writing.open && (
            <Composer
              key={writing.open.id}
              draft={writing.open}
              accounts={accounts}
              helps={helps}
              ask={writing.toWrite?.id === writing.open.id ? writing.toWrite.words : undefined}
              answersIn={
                opened?.mail.row.id === writing.open.about ? opened.mail.row.source_id : undefined
              }
              onChanged={() => void writing.reload()}
              onClose={(said) => {
                writing.show(null);
                if (said) filing.setNote({ text: said });
              }}
            />
          )}
          {prefs.stacked && !sorting && openId !== null && (
            <MailTalk
              mails={talk}
              openId={talk.some((m) => m.id === openId) ? openId : (opened?.mail.row.id ?? openId)}
              onOpen={(id) => void open(id)}
            />
          )}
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
              leaving={coming}
              account={accounts.find((a) => a.source_id === opened.mail.row.source_id)}
              color={colors.get(opened.mail.row.source_id) ?? "currentColor"}
              onWrite={
                placeOf(opened.mail.row)?.role === "drafts"
                  ? undefined
                  : (kind) => write(kind, opened.mail.row.id)
              }
              others={hasOthers(
                opened.mail.row.from,
                [...opened.mail.to, ...opened.mail.cc],
                accounts,
              )}
              onUntag={(tag) => void putTag(allOf(opened.mail.row), tag, false)}
              actions={
                <>
                  {!["junk", "trash", "drafts"].includes(placeOf(opened.mail.row)?.role ?? "") && (
                    <TagPick
                      key={opened.mail.row.id}
                      tags={data.lists?.tags ?? []}
                      on={opened.mail.row.tags}
                      onPut={(tag, on) => void putTag(allOf(opened.mail.row), tag, on)}
                      onMake={async (name) => (await makeMailTag(name)).id}
                    />
                  )}
                  {!searching && scope.kind === "waiting" && listed(opened.mail.row.id) && (
                    <Button
                      size="xs"
                      data-help="mail-lists"
                      title={say("Take it off this list until a newer mail comes")}
                      onClick={() => void settle(opened.mail.row)}
                    >
                      {say("Not waiting")}
                    </Button>
                  )}
                  {filingButtons(opened.mail.row)}
                </>
              }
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
            openError === null &&
            !writing.open &&
            !whom &&
            writing.starting === null && (
              <p className="p-6 text-sm text-ink3">{say("Pick a mail to read it.")}</p>
            )
          )}
        </section>
      </div>
      {tidying && (
        <MailTidy
          accounts={tidiable}
          moves={tidy.moves}
          onMake={async (sourceId, name) => {
            const id = await filing.make(sourceId, name);
            await data.reloadAccounts();
            return id;
          }}
          onChanged={tidy.reload}
          onRule={(rule) => {
            setTidying(false);
            setRuling(rule);
          }}
          onClose={() => setTidying(false)}
        />
      )}
      {ruling && (
        <MailRules
          first={ruling === true ? null : ruling}
          accounts={accounts}
          tags={data.lists?.tags ?? []}
          onClose={() => setRuling(false)}
          onChanged={() => void data.reload()}
          onDid={(done, folder, archived) => {
            close();
            void filing.did(done, folder, archived);
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={say("Delete the tag {x}?", { x: deleting?.name ?? "" })}
        confirmLabel={say("Delete the tag")}
        danger
        initialFocus="cancel"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) void changeTag(deleteMailTag(deleting.id));
          setDeleting(null);
        }}
      >
        <p>{say("It comes off every mail that has it. The mail stays.")}</p>
      </ConfirmDialog>
    </div>
  );
}
