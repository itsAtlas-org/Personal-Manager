// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An account's folders as the Mail tab's column draws them: the ones every mailbox has first, in the
// order mail apps use, then the person's own. A name with a slash in it stands under the folder the part
// before the slash names, as Gmail shows its labels, also when there is no such folder of its own.

import { allEntry, folderEntry, listEntry, starredEntry } from "./mailPrefs";
import type { MailAccount, MailFolder, MailLists, MailScope } from "./types";
import { say, sayAs } from "../kit/lib/words";

export interface FolderNode {
  /** The name it is hidden and unfolded by. */
  entry: string;
  /** Its whole name, and the part of it that is said under its parent. */
  path: string;
  name: string;
  /** Null for one that only holds others. */
  scope: MailScope | null;
  unread: number;
  inside: FolderNode[];
}

const FIRST: MailFolder["role"][] = ["drafts", "sent", "archive", "all", "junk", "trash"];
/** Nobody waits for the unread in these, and All mail would count the inbox again. */
const UNCOUNTED: ReadonlySet<MailFolder["role"]> = new Set(["drafts", "sent", "all", "trash"]);

/** `Work/2026` as its parts. One that isn't made that way (`a//b`, `/a`) is one name. */
function parts(name: string): string[] {
  const all = name.split("/");
  return all.some((p) => p.trim() === "") ? [name] : all;
}

/** The last part of a nested name, which is what tells `Work/2026/Trips` from its neighbours. */
export const folderEnd = (name: string): string => parts(name).slice(-1)[0];

/** The folders a nested one stands in, "Work / 2026". Empty for one that stands in none. */
export const foldersAbove = (name: string): string => parts(name).slice(0, -1).join(" / ");

const one = (account: MailAccount, f: MailFolder, name: string): FolderNode => ({
  entry: folderEntry(account, f),
  path: f.name,
  name,
  scope: { kind: "folder", id: f.id },
  unread: UNCOUNTED.has(f.role) ? 0 : f.unread,
  inside: [],
});

/** What the provider calls a mail that was marked. */
export const starWord = (provider?: MailAccount["provider"]) =>
  provider === "gmail" ? say("Starred") : say("Flagged");

/** What stands under an account, without its inbox. What is hidden is left out, with what is in it. */
export function folderNodes(
  account: MailAccount,
  hidden: ReadonlySet<string> = new Set(),
): FolderNode[] {
  if (account.folders.length === 0) return [];
  const usual = FIRST.flatMap((role) => account.folders.filter((f) => f.role === role)).map((f) =>
    one(account, f, f.name),
  );
  const starred: FolderNode = {
    entry: starredEntry(account),
    path: starWord(account.provider),
    name: starWord(account.provider),
    scope: { kind: "flagged", source_id: account.source_id },
    unread: 0,
    inside: [],
  };
  const own: FolderNode[] = [];
  const byPath = new Map<string, FolderNode>();
  const at = (path: string[]): FolderNode => {
    const whole = path.join("/");
    const had = byPath.get(whole);
    if (had) return had;
    const node: FolderNode = {
      entry: folderEntry(account, { name: whole }),
      path: whole,
      name: path[path.length - 1],
      scope: null,
      unread: 0,
      inside: [],
    };
    byPath.set(whole, node);
    (path.length > 1 ? at(path.slice(0, -1)).inside : own).push(node);
    return node;
  };
  for (const f of account.folders.filter((x) => x.role === "other")) {
    const path = parts(f.name);
    Object.assign(at(path), { ...one(account, f, path[path.length - 1]), inside: at(path).inside });
  }
  const seen = (nodes: FolderNode[]): FolderNode[] =>
    nodes
      .filter((n) => !hidden.has(n.entry))
      .map((n) => ({ ...n, inside: seen(n.inside) }))
      // One that only held others goes with the last of them.
      .filter((n) => n.scope !== null || n.inside.length > 0);
  return seen([starred, ...usual, ...own]);
}

const ALL_NAMES: [MailFolder["role"], string][] = [
  ["drafts", say("Drafts")],
  ["sent", say("Sent")],
  ["archive", sayAs("a place", "Archive")],
  ["junk", say("Spam")],
  ["trash", say("Bin")],
];

/** The folders every mailbox has, each for all accounts together. None with a single account: its own
 *  are the same. */
export function allNodes(
  accounts: readonly MailAccount[],
  hidden: ReadonlySet<string> = new Set(),
): FolderNode[] {
  if (accounts.length < 2) return [];
  const node = (entry: string, name: string, scope: MailScope, unread = 0): FolderNode => ({
    entry,
    path: name,
    name,
    scope,
    unread,
    inside: [],
  });
  const folders = accounts.flatMap((a) => a.folders);
  const usual = ALL_NAMES.flatMap(([role, name]) => {
    const these = folders.filter((f) => f.role === role);
    if (these.length === 0) return [];
    const unread = UNCOUNTED.has(role) ? 0 : these.reduce((n, f) => n + f.unread, 0);
    return [node(allEntry(role), name, { kind: "role", role }, unread)];
  });
  return [
    node(allEntry("starred"), say("Starred"), { kind: "flagged" }),
    ...usual,
    node(allEntry("everything"), say("All mail"), { kind: "everything" }),
  ].filter((n) => !hidden.has(n.entry));
}

/** The lists PM makes itself, over all accounts. */
export const OWN_LISTS: {
  entry: string;
  name: string;
  scope: MailScope;
  /** What its number counts, for a screen reader. */
  counts: string;
  of: (lists: MailLists) => number;
}[] = [
  {
    entry: listEntry("you"),
    name: say("Waiting on you"),
    scope: { kind: "waiting", list: "you" },
    counts: "mails",
    of: (l) => l.you,
  },
  {
    entry: listEntry("others"),
    name: say("Waiting on others"),
    scope: { kind: "waiting", list: "others" },
    counts: "mails",
    of: (l) => l.others,
  },
  {
    entry: listEntry("newsletters"),
    name: say("Newsletters"),
    scope: { kind: "newsletters" },
    counts: "unread",
    of: (l) => l.newsletters,
  },
];

/** Whether mail may still come to a list PM shows as empty, since the mailbox isn't all copied. */
export function stillComing(scope: MailScope, accounts: readonly MailAccount[]): boolean {
  return accounts
    .filter((a) => !a.needs_reconnect)
    .some((a) => {
      if (a.last_synced_at === null && a.folders.length === 0) return true;
      switch (scope.kind) {
        case "folder":
          return a.folders.some((f) => f.id === scope.id && f.coming);
        case "inboxes":
          return a.folders.some((f) => f.role === "inbox" && f.coming);
        case "role":
          return a.folders.some((f) => f.role === scope.role && f.coming);
        case "flagged":
          if (scope.source_id !== undefined && scope.source_id !== a.source_id) return false;
          return a.folders.some((f) => f.coming);
        case "everything":
        case "waiting":
        case "newsletters":
        case "tag":
          return a.folders.some((f) => f.coming);
      }
    });
}

/** Every node, each before what is in it. */
export const flat = (nodes: readonly FolderNode[]): FolderNode[] =>
  nodes.flatMap((n) => [n, ...flat(n.inside)]);

/** The unread a folded one stands for: its own and what is in it. */
export const unreadIn = (node: FolderNode): number =>
  node.inside.reduce((n, x) => n + unreadIn(x), node.unread);

export const sameScope = (a: MailScope | null, b: MailScope | null): boolean =>
  a !== null &&
  b !== null &&
  a.kind === b.kind &&
  (a.kind !== "folder" || (b.kind === "folder" && a.id === b.id)) &&
  (a.kind !== "tag" || (b.kind === "tag" && a.id === b.id)) &&
  (a.kind !== "waiting" || (b.kind === "waiting" && a.list === b.list)) &&
  (a.kind !== "role" || (b.kind === "role" && a.role === b.role)) &&
  (a.kind !== "flagged" || (b.kind === "flagged" && a.source_id === b.source_id));
