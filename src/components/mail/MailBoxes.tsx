// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail tab's first column, in parts. The inboxes: all of them together, and under that each
// one, which the arrow folds away. Then the lists PM makes itself and the person's tags, and then the folders and labels: those of the one inbox being looked at,
// or of every account, each under its address with an arrow of its own, after the ones they all have, for
// all of them together. A folder in a folder stands under
// it, folded until its arrow is pressed. Entries hide and come back as
// PM's own sidebar's do: right-click one to hide it, right-click the empty space (or All inboxes) for
// the list of all of them.

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { openContextMenu, wantsAppMenu, type MenuItem } from "../../lib/contextMenu";
import {
  allNodes,
  flat,
  folderNodes,
  OWN_LISTS,
  sameScope,
  unreadIn,
  type FolderNode,
} from "../../lib/mailFolders";
import {
  ALL_FOLDERS,
  foldersEntry,
  inboxEntry,
  tagEntry,
  type MailPrefs,
} from "../../lib/mailPrefs";
import type { MailAccount, MailLists, MailScope, MailTag } from "../../lib/types";
import { PANE_LAYER } from "../../lib/streamWindow";
import { cn, Input } from "../ui";
import { say } from "../../kit/lib/words";

/** The account's colour, beside its address wherever a mail of it is named. */
export const AccountDot = ({ color }: { color: string }) => (
  <span
    aria-hidden
    className="block h-2.5 w-2.5 shrink-0 rounded-full"
    style={{ background: color }}
  />
);

interface Entry {
  id: string;
  label: string;
}

/** Folders that fold away together: an account's, or the ones all of them have. */
interface Group {
  entry: string;
  label: string;
  dot: string | null;
  nodes: FolderNode[];
}

/** The arrow that folds what is under it away. */
function Fold(o: {
  open: boolean;
  label: string;
  what: string;
  onFold: (closed: boolean) => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={o.open}
      aria-label={o.label}
      title={o.open ? say("Hide {what}", { what: o.what }) : say("Show {what}", { what: o.what })}
      onClick={() => o.onFold(o.open)}
      className="grid h-6 w-6 shrink-0 place-items-center rounded-[var(--radius-sm)] text-ink3 hover:bg-surface hover:text-ink"
    >
      <span
        aria-hidden
        className={cn("text-base leading-none transition-transform", o.open && "rotate-90")}
      >
        ›
      </span>
    </button>
  );
}

/** A tag's new name, where the tag stood. Enter or going elsewhere keeps it, Escape doesn't. */
function Rename({ tag, onDone }: { tag: MailTag; onDone: (name: string | null) => void }) {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const end = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name?.trim() && name.trim() !== tag.name ? name.trim() : null);
  };
  useEffect(() => {
    // After the menu it came from gave the focus back.
    const timer = window.setTimeout(() => field.current?.select(), 0);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <Input
      ref={field}
      aria-label={say("New name for {name}", { name: tag.name })}
      defaultValue={tag.name}
      maxLength={40}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") end(e.currentTarget.value);
        if (e.key === "Escape") {
          e.stopPropagation();
          end(null);
        }
      }}
      onBlur={(e) => end(e.currentTarget.value)}
    />
  );
}

interface Props {
  accounts: readonly MailAccount[];
  colors: ReadonlyMap<string, string>;
  /** Null until PM has counted. */
  lists: MailLists | null;
  /** Null while a search is showing: it looks through everything, so no entry is the one shown. */
  scope: MailScope | null;
  /** The one account whose folders to show, or null for every account's. */
  only: string | null;
  prefs: MailPrefs;
  onPick: (scope: MailScope) => void;
  onFold: (closed: boolean) => void;
  onFoldFolders: (entry: string, closed: boolean) => void;
  onFoldOne: (entry: string, open: boolean) => void;
  onShow: (entry: string, shown: boolean) => void;
  onRenameTag: (tag: MailTag, name: string) => void;
  onDeleteTag: (tag: MailTag) => void;
}

export function MailBoxes(props: Props) {
  const { accounts, colors, lists, scope, only, prefs, onPick, onFold, onShow } = props;
  const nav = useRef<HTMLElement>(null);
  const shown = (entry: string) => !prefs.hidden.has(entry);
  const [renaming, setRenaming] = useState<number | null>(null);
  const tags = lists?.tags ?? [];

  // Every entry that can be hidden, as the column draws them. What stands under a hidden one isn't
  // offered until that is back.
  const entries = (hidden: ReadonlySet<string>): Entry[] => [
    ...accounts.map((a) => ({ id: inboxEntry(a), label: a.address })),
    ...OWN_LISTS.map((l) => ({ id: l.entry, label: l.name })),
    ...tags.map((t) => ({ id: tagEntry(t), label: say("{name} (tag)", { name: t.name }) })),
    ...(accounts.length > 1 ? [{ id: ALL_FOLDERS, label: say("All emails") }] : []),
    ...(hidden.has(ALL_FOLDERS) ? [] : allNodes(accounts)).map((n) => ({
      id: n.entry,
      label: say("{name} (all emails)", { name: n.name }),
    })),
    ...accounts.flatMap((a) => {
      const nodes = folderNodes(a);
      if (nodes.length === 0) return [];
      const offered = (some: FolderNode[]): FolderNode[] =>
        some.flatMap((n) => [n, ...(hidden.has(n.entry) ? [] : offered(n.inside))]);
      return [
        { id: foldersEntry(a), label: say("Folders of {address}", { address: a.address }) },
        ...(hidden.has(foldersEntry(a)) ? [] : offered(nodes)).map((n) => ({
          id: n.entry,
          label: accounts.length > 1 ? `${n.path} (${a.address})` : n.path,
        })),
      ];
    }),
  ];

  function hide(entry: string) {
    onShow(entry, false);
    // The row that had focus is gone: All inboxes is always there.
    setTimeout(() => nav.current?.querySelector<HTMLElement>("[data-mail-all]")?.focus(), 0);
  }

  function onMenu(e: MouseEvent) {
    if (!wantsAppMenu(e)) return;
    const row =
      e.target instanceof Element ? e.target.closest<HTMLElement>("[data-mail-entry]") : null;
    const entry = entries(prefs.hidden).find((x) => x.id === row?.dataset.mailEntry);
    if (entry) {
      const tag = tags.find((t) => tagEntry(t) === entry.id);
      openContextMenu(e, entry.label, [
        { label: say("Hide {label}", { label: entry.label }), onSelect: () => hide(entry.id) },
        ...(tag
          ? [
              { label: say("Rename"), onSelect: () => setRenaming(tag.id) },
              { label: say("Delete the tag…"), onSelect: () => props.onDeleteTag(tag) },
            ]
          : []),
      ]);
      return;
    }
    // The menu stays open while entries are ticked, and asks for its items again before the list is
    // drawn again: so it keeps its own count of what is hidden.
    const hidden = new Set(prefs.hidden);
    openContextMenu(
      e,
      say("Shown in this column"),
      () =>
        entries(hidden).map((x): MenuItem => ({
          label: x.label,
          checked: !hidden.has(x.id),
          toggle: true,
          onSelect: () => {
            const show = hidden.has(x.id);
            if (show) hidden.delete(x.id);
            else hidden.add(x.id);
            onShow(x.id, show);
          },
        })),
      { search: say("Find an inbox or folder") },
    );
  }

  const row = (o: {
    key: string;
    label: string;
    /** Its whole name, where the label is a part. */
    title?: string;
    count: number;
    /** What the number counts, when that isn't the unread. */
    counts?: string;
    on: boolean;
    lead?: ReactNode;
    entry?: string;
    className?: string;
    onClick: () => void;
  }) => (
    <button
      key={o.key}
      type="button"
      data-mail-all={o.entry === undefined ? "" : undefined}
      aria-current={o.on ? "true" : undefined}
      title={o.title ?? o.label}
      onClick={o.onClick}
      className={cn(
        "pm-filter flex w-full min-w-0 items-center gap-2 rounded-[var(--radius-sm)] py-1.5 pr-2 text-left text-sm",
        o.on ? "bg-accent-soft text-ink" : "text-ink2 hover:bg-surface",
        o.className,
      )}
    >
      {o.lead}
      <span className="min-w-0 flex-1 truncate">{o.label}</span>
      {o.count > 0 && (
        <span className="shrink-0 text-xs text-ink3">
          {o.count}
          <span className="sr-only"> {o.counts ?? say("unread")}</span>
        </span>
      )}
    </button>
  );

  const inboxes = accounts.flatMap((a) => a.folders.filter((f) => f.role === "inbox"));
  const open = !prefs.accountsClosed;
  const isOn = (one: MailScope | null) => sameScope(scope, one);
  const groups: Group[] = accounts
    .filter((a) => (only === null || a.source_id === only) && shown(foldersEntry(a)))
    .map((a) => ({
      entry: foldersEntry(a),
      label: a.address,
      dot: colors.get(a.source_id) ?? "currentColor",
      nodes: folderNodes(a, prefs.hidden),
    }))
    .filter((g) => g.nodes.length > 0);
  const together = only === null && shown(ALL_FOLDERS) ? allNodes(accounts, prefs.hidden) : [];
  if (together.length > 0)
    groups.unshift({ entry: ALL_FOLDERS, label: say("All emails"), dot: null, nodes: together });

  /** A folder, with its arrow and what is in it. Where none has any, no room is kept for arrows. */
  const folder = (n: FolderNode, depth: number, nested: boolean): ReactNode => {
    const unfolded = prefs.foldersOpen.has(n.entry);
    const fold = (closed: boolean) => props.onFoldOne(n.entry, !closed);
    const has = n.inside.length > 0;
    return (
      <li key={n.entry} className="min-w-0">
        <div
          className="flex min-w-0 items-center gap-0.5"
          data-mail-entry={n.entry}
          style={{ paddingLeft: `${depth * 0.75}rem` }}
        >
          {has ? (
            <Fold
              open={unfolded}
              label={say("Folders in {path}", { path: n.path })}
              what={say("what is in {name}", { name: n.name })}
              onFold={fold}
            />
          ) : (
            nested && <span aria-hidden className="block w-6 shrink-0" />
          )}
          {row({
            key: n.entry,
            label: n.name,
            title: n.path,
            count: has && !unfolded ? unreadIn(n) : n.unread,
            on: isOn(n.scope),
            entry: n.entry,
            className: nested ? "pl-1" : named ? "pl-[1.75rem]" : "pl-2",
            // One that only holds others opens and closes.
            onClick: () => (n.scope ? onPick(n.scope) : fold(unfolded)),
          })}
        </div>
        {has && unfolded && (
          <ul
            aria-label={say("Folders in {path}", { path: n.path })}
            className="m-0 flex list-none flex-col gap-0.5 p-0"
          >
            {n.inside.map((x) => folder(x, depth + 1, nested))}
          </ul>
        )}
      </li>
    );
  };

  // With one inbox to look at, whose folders they are is plain.
  const named = only === null && accounts.length > 1;
  return (
    <nav
      ref={nav}
      aria-label={say("Inboxes and folders")}
      data-help="mail-boxes"
      className={cn("flex shrink-0 grow flex-col gap-0.5 p-2", PANE_LAYER)}
      onContextMenu={onMenu}
    >
      <div className="flex items-center gap-0.5">
        <Fold
          open={open}
          label={say("Separate inboxes")}
          what={say("the separate inboxes")}
          onFold={onFold}
        />
        {row({
          key: "all",
          label: say("All inboxes"),
          count: inboxes.reduce((n, f) => n + f.unread, 0),
          on: scope?.kind === "inboxes",
          className: "pl-1 font-medium",
          onClick: () => onPick({ kind: "inboxes" }),
        })}
      </div>
      {open && (
        <ul
          aria-label={say("Separate inboxes")}
          className="m-0 flex list-none flex-col gap-0.5 p-0"
        >
          {accounts
            .filter((a) => shown(inboxEntry(a)))
            .map((a) => {
              const inbox = a.folders.find((f) => f.role === "inbox");
              return (
                <li key={a.source_id} data-mail-entry={inboxEntry(a)}>
                  {row({
                    key: a.source_id,
                    label: a.address,
                    count: inbox?.unread ?? 0,
                    on: isOn(inbox ? { kind: "folder", id: inbox.id } : null),
                    entry: inboxEntry(a),
                    className: "pl-2",
                    lead: <AccountDot color={colors.get(a.source_id) ?? "currentColor"} />,
                    onClick: () => inbox && onPick({ kind: "folder", id: inbox.id }),
                  })}
                </li>
              );
            })}
        </ul>
      )}
      {OWN_LISTS.some((l) => shown(l.entry)) && (
        <ul
          aria-label={say("Lists PM makes")}
          data-help="mail-lists"
          className="m-0 mt-3 flex list-none flex-col gap-0.5 border-t border-border p-0 pt-3"
        >
          {OWN_LISTS.filter((l) => shown(l.entry)).map((l) => (
            <li key={l.entry} data-mail-entry={l.entry}>
              {row({
                key: l.entry,
                label: l.name,
                count: lists ? l.of(lists) : 0,
                counts: l.counts,
                on: isOn(l.scope),
                entry: l.entry,
                className: "pl-2",
                onClick: () => onPick(l.scope),
              })}
            </li>
          ))}
        </ul>
      )}
      {tags.some((t) => shown(tagEntry(t))) && (
        <>
          <h2
            id="mail-tags-title"
            className="mt-3 border-t border-border px-2 pb-1 pt-3 text-xs font-medium text-ink3"
          >
            {say("Tags")}
          </h2>
          <ul
            aria-labelledby="mail-tags-title"
            data-help="mail-tags"
            className="m-0 flex list-none flex-col gap-0.5 p-0"
          >
            {tags
              .filter((t) => shown(tagEntry(t)))
              .map((t) => (
                <li key={t.id} data-mail-entry={tagEntry(t)}>
                  {renaming === t.id ? (
                    <Rename
                      tag={t}
                      onDone={(name) => {
                        setRenaming(null);
                        if (name) props.onRenameTag(t, name);
                      }}
                    />
                  ) : (
                    row({
                      key: tagEntry(t),
                      label: t.name,
                      count: t.unread,
                      on: isOn({ kind: "tag", id: t.id }),
                      entry: tagEntry(t),
                      className: "pl-2",
                      onClick: () => onPick({ kind: "tag", id: t.id }),
                    })
                  )}
                </li>
              ))}
          </ul>
        </>
      )}
      {groups.length > 0 && (
        <h2 className="mt-3 border-t border-border px-2 pb-1 pt-3 text-xs font-medium text-ink3">
          {say("Folders and labels")}
        </h2>
      )}
      {groups.map(({ entry, label, dot, nodes }) => {
        const unfolded = !named || !prefs.foldersClosed.has(entry);
        const nested = flat(nodes).some((n) => n.inside.length > 0);
        return (
          <div key={entry} className="flex flex-col gap-0.5">
            {named && (
              <div className="flex min-w-0 items-center gap-1" data-mail-entry={entry}>
                <Fold
                  open={unfolded}
                  label={say("Folders of {label}", { label })}
                  what={say("the folders of {label}", { label })}
                  onFold={(closed) => props.onFoldFolders(entry, closed)}
                />
                {dot && <AccountDot color={dot} />}
                <span className="min-w-0 flex-1 truncate text-xs text-ink3" title={label}>
                  {label}
                </span>
              </div>
            )}
            {unfolded && (
              <ul
                aria-label={say("Folders of {label}", { label })}
                className="m-0 flex list-none flex-col gap-0.5 p-0"
              >
                {nodes.map((n) => folder(n, 0, nested))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}
