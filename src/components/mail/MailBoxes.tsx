// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail tab's first column: All inboxes, and under it each account's inbox with its folders. The
// arrow beside All inboxes folds the separate accounts away. Entries hide and come back as PM's own
// sidebar's do: right-click one to hide it, right-click the empty space (or All inboxes) for the list
// of all of them.

import { useRef, type MouseEvent, type ReactNode } from "react";
import { openContextMenu, wantsAppMenu, type MenuItem } from "../../lib/contextMenu";
import { folderEntry, inboxEntry, type MailPrefs } from "../../lib/mailPrefs";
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

interface Props {
  accounts: readonly MailAccount[];
  colors: ReadonlyMap<string, string>;
  /** Null while a search is showing: it looks through everything, so no entry is the one shown. */
  scope: MailScope | null;
  prefs: MailPrefs;
  onPick: (scope: MailScope) => void;
  onFold: (closed: boolean) => void;
  onShow: (entry: string, shown: boolean) => void;
}

export function MailBoxes({ accounts, colors, scope, prefs, onPick, onFold, onShow }: Props) {
  const nav = useRef<HTMLElement>(null);
  const shown = (entry: string) => !prefs.hidden.has(entry);

  // Every entry that can be hidden, as the list draws them. A hidden inbox's folders went with it, so
  // they aren't offered until it is back.
  const entries = (hidden: ReadonlySet<string>): Entry[] =>
    accounts.flatMap((a) => [
      { id: inboxEntry(a), label: a.address },
      ...(hidden.has(inboxEntry(a))
        ? []
        : a.folders
            .filter((f) => f.role !== "inbox")
            .map((f) => ({
              id: folderEntry(a, f),
              label: accounts.length > 1 ? `${f.name} (${a.address})` : f.name,
            }))),
    ]);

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
    openContextMenu(e, "Shown in this list", () =>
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
  return (
    <nav
      ref={nav}
      aria-label="Inboxes"
      data-help="mail-boxes"
      className="flex shrink-0 grow flex-col gap-0.5 p-2"
      onContextMenu={onMenu}
    >
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          aria-expanded={open}
          aria-label="Separate inboxes"
          title={open ? "Hide the separate inboxes" : "Show the separate inboxes"}
          onClick={() => onFold(open)}
          className="grid h-6 w-6 shrink-0 place-items-center rounded-[var(--radius-sm)] text-ink3 hover:bg-surface hover:text-ink"
        >
          <span
            aria-hidden
            className={cn("text-base leading-none transition-transform", open && "rotate-90")}
          >
            ›
          </span>
        </button>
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
              const folders = a.folders.filter(
                (f) => f.role !== "inbox" && shown(folderEntry(a, f)),
              );
              const isOn = (id: number | undefined) => scope?.kind === "folder" && scope.id === id;
              return (
                <li key={a.source_id}>
                  <div data-mail-entry={inboxEntry(a)}>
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
                  </div>
                  {folders.length > 0 && (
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
                            className: "pl-[1.625rem]",
                            onClick: () => onPick({ kind: "folder", id: f.id }),
                          })}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
        </ul>
      )}
    </nav>
  );
}
