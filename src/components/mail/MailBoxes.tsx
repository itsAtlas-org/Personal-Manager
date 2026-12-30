// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail tab's first column, in two parts. The inboxes: all of them together, and under that each
// one, which the arrow folds away. Then the folders and labels: those of the one inbox being looked at,
// or of every account, each under its address with an arrow of its own. Entries hide and come back as
// PM's own sidebar's do: right-click one to hide it, right-click the empty space (or All inboxes) for
// the list of all of them.

import { useRef, type MouseEvent, type ReactNode } from "react";
import { openContextMenu, wantsAppMenu, type MenuItem } from "../../lib/contextMenu";
import { folderEntry, foldersEntry, inboxEntry, type MailPrefs } from "../../lib/mailPrefs";
import type { MailAccount, MailScope } from "../../lib/types";
import { cn } from "../ui";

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
      title={`${o.open ? "Hide" : "Show"} ${o.what}`}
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

interface Props {
  accounts: readonly MailAccount[];
  colors: ReadonlyMap<string, string>;
  /** Null while a search is showing: it looks through everything, so no entry is the one shown. */
  scope: MailScope | null;
  /** The one account whose folders to show, or null for every account's. */
  only: string | null;
  prefs: MailPrefs;
  onPick: (scope: MailScope) => void;
  onFold: (closed: boolean) => void;
  onFoldFolders: (entry: string, closed: boolean) => void;
  onShow: (entry: string, shown: boolean) => void;
}

export function MailBoxes(props: Props) {
  const { accounts, colors, scope, only, prefs, onPick, onFold, onFoldFolders, onShow } = props;
  const nav = useRef<HTMLElement>(null);
  const shown = (entry: string) => !prefs.hidden.has(entry);

  // Every entry that can be hidden, as the column draws them. Folders hidden all together aren't offered
  // one by one until they are back.
  const entries = (hidden: ReadonlySet<string>): Entry[] => [
    ...accounts.map((a) => ({ id: inboxEntry(a), label: a.address })),
    ...accounts.flatMap((a) => {
      const folders = a.folders.filter((f) => f.role !== "inbox");
      if (folders.length === 0) return [];
      return [
        { id: foldersEntry(a), label: `Folders of ${a.address}` },
        ...(hidden.has(foldersEntry(a)) ? [] : folders).map((f) => ({
          id: folderEntry(a, f),
          label: accounts.length > 1 ? `${f.name} (${a.address})` : f.name,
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
      openContextMenu(e, entry.label, [
        { label: `Hide ${entry.label}`, onSelect: () => hide(entry.id) },
      ]);
      return;
    }
    // The menu stays open while entries are ticked, and asks for its items again before the list is
    // drawn again: so it keeps its own count of what is hidden.
    const hidden = new Set(prefs.hidden);
    openContextMenu(e, "Shown in this column", () =>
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
    );
  }

  const row = (o: {
    key: string;
    label: string;
    count: number;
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
      title={o.label}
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
          <span className="sr-only"> unread</span>
        </span>
      )}
    </button>
  );

  const inboxes = accounts.flatMap((a) => a.folders.filter((f) => f.role === "inbox"));
  const open = !prefs.accountsClosed;
  const isOn = (id: number | undefined) => scope?.kind === "folder" && scope.id === id;
  const groups = accounts
    .filter((a) => (only === null || a.source_id === only) && shown(foldersEntry(a)))
    .map((a) => ({
      account: a,
      folders: a.folders.filter((f) => f.role !== "inbox" && shown(folderEntry(a, f))),
    }))
    .filter((g) => g.folders.length > 0);
  // With one inbox to look at, whose folders they are is plain.
  const named = only === null && accounts.length > 1;
  return (
    <nav
      ref={nav}
      aria-label="Inboxes and folders"
      data-help="mail-boxes"
      className="flex shrink-0 grow flex-col gap-0.5 p-2"
      onContextMenu={onMenu}
    >
      <div className="flex items-center gap-0.5">
        <Fold open={open} label="Separate inboxes" what="the separate inboxes" onFold={onFold} />
        {row({
          key: "all",
          label: "All inboxes",
          count: inboxes.reduce((n, f) => n + f.unread, 0),
          on: scope?.kind === "inboxes",
          className: "pl-1 font-medium",
          onClick: () => onPick({ kind: "inboxes" }),
        })}
      </div>
      {open && (
        <ul aria-label="Separate inboxes" className="m-0 flex list-none flex-col gap-0.5 p-0">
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
                    on: isOn(inbox?.id),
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
      {groups.length > 0 && (
        <h2 className="mt-3 border-t border-border px-2 pb-1 pt-3 text-xs font-medium text-ink3">
          Folders and labels
        </h2>
      )}
      {groups.map(({ account: a, folders }) => {
        const entry = foldersEntry(a);
        const unfolded = !named || !prefs.foldersClosed.has(entry);
        return (
          <div key={a.source_id} className="flex flex-col gap-0.5">
            {named && (
              <div className="flex min-w-0 items-center gap-1" data-mail-entry={entry}>
                <Fold
                  open={unfolded}
                  label={`Folders of ${a.address}`}
                  what={`the folders of ${a.address}`}
                  onFold={(closed) => onFoldFolders(entry, closed)}
                />
                <AccountDot color={colors.get(a.source_id) ?? "currentColor"} />
                <span className="min-w-0 flex-1 truncate text-xs text-ink3" title={a.address}>
                  {a.address}
                </span>
              </div>
            )}
            {unfolded && (
              <ul
                aria-label={`Folders of ${a.address}`}
                className="m-0 flex list-none flex-col gap-0.5 p-0"
              >
                {folders.map((f) => (
                  <li key={f.id} data-mail-entry={folderEntry(a, f)}>
                    {row({
                      key: String(f.id),
                      label: f.name,
                      // Nobody waits for the unread in Sent, and All mail would count the inbox again.
                      count: f.role === "sent" || f.role === "all" ? 0 : f.unread,
                      on: isOn(f.id),
                      entry: folderEntry(a, f),
                      className: named ? "pl-[1.75rem]" : "pl-2",
                      onClick: () => onPick({ kind: "folder", id: f.id }),
                    })}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}
