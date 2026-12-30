// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail tab's list: one row a mail, newest first, under the day it came. In a list that mixes
// accounts every row says which inbox it came to, in words beside the account's colour.

import { useRef, type KeyboardEvent } from "react";
import {
  dayHeading,
  labelsToShow,
  mailTime,
  partyName,
  subjectWords,
  whereWords,
} from "../../lib/mail";
import { folderEnd, starWord } from "../../lib/mailFolders";
import { personCircleBackground, personInitials } from "../../lib/people";
import type { MailAccount, MailRow } from "../../lib/types";
import { Button } from "../ui";
import { AccountDot } from "./MailBoxes";

/** The one the mail is with: its sender, or whom the person wrote to. */
const other = (m: MailRow) => m.to[0] ?? m.from;
const withWhom = (m: MailRow) =>
  m.to.length > 0 ? `To ${m.to.map(partyName).join(", ")}` : partyName(m.from);

/** What is worth knowing of a mail before it is open. */
const marksOf = (m: MailRow, account?: MailAccount) =>
  [
    m.flagged ? starWord(account?.provider) : "",
    m.answered ? "Replied" : "",
    m.files > 0 ? `${m.files} ${m.files === 1 ? "file" : "files"}` : "",
  ]
    .filter(Boolean)
    .join(", ");

interface Props {
  rows: readonly MailRow[];
  accounts: readonly MailAccount[];
  colors: ReadonlyMap<string, string>;
  openId: number | null;
  /** The list goes past the inboxes (a search), so a row says its folder too. */
  withFolder: boolean;
  /** One account's own folder: nothing to tell apart. */
  oneAccount: boolean;
  /** The label that is open: every row has it, so none says it. */
  openLabel: string | null;
  /** And the tag. */
  openTag: number | null;
  more: boolean;
  loadingMore: boolean;
  now: Date;
  /** The folder a mail that was read is expected in, and why. */
  folderFor: (row: MailRow) => { name: string; title: string } | null;
  onFile: (row: MailRow) => void;
  onOpen: (row: MailRow) => void;
  onMore: () => void;
}

export function MailList(p: Props) {
  const list = useRef<HTMLUListElement>(null);

  /** The arrow keys walk the rows; Enter opens the one with focus, as any button. */
  function onKeyDown(e: KeyboardEvent) {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.ctrlKey || e.metaKey || e.altKey)
      return;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-mail-main]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    rows[at + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
  }

  let day = "";
  return (
    <ul
      ref={list}
      aria-label="Messages"
      data-help="mail-list"
      onKeyDown={onKeyDown}
      className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0"
    >
      {p.rows.map((m) => {
        const on = m.id === p.openId;
        const heading = dayHeading(m.received_at, p.now);
        const newDay = heading !== day;
        day = heading;
        const where = whereWords(m, p.oneAccount ? [] : p.accounts, p.withFolder);
        const mixed = !p.oneAccount && p.accounts.length > 1;
        const color = p.colors.get(m.source_id);
        const marks = marksOf(
          m,
          p.accounts.find((a) => a.source_id === m.source_id),
        );
        // Read, so dealt with: what is left is to put it away.
        const folder = m.unread ? null : p.folderFor(m);
        const labels = labelsToShow(m, p.withFolder, p.openLabel);
        const tags = m.tags.filter((t) => t.id !== p.openTag);
        return (
          <li key={m.id}>
            {newDay && (
              <h2 className="px-4 pb-1 pt-3 text-xs font-semibold text-ink3">{heading}</h2>
            )}
            <div
              data-active={on ? "" : undefined}
              className={`pm-people-row flex items-start gap-3 border-b border-border px-4 py-2.5 ${
                on ? "bg-accent-soft" : "hover:bg-surface"
              }`}
            >
              <span
                aria-hidden
                style={{ background: personCircleBackground(other(m).address || other(m).name) }}
                className="pm-people-circle mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-semibold text-ink"
              >
                {personInitials(partyName(other(m)))}
              </span>
              <button
                type="button"
                data-mail-main={m.id}
                aria-current={on ? "true" : undefined}
                onClick={() => p.onOpen(m)}
                className="min-w-0 flex-1 text-left"
              >
                <span className="flex items-baseline gap-2">
                  <span
                    className={`min-w-0 flex-1 truncate text-sm text-ink ${m.unread ? "font-bold" : ""}`}
                  >
                    {m.unread && <span className="sr-only">Unread, </span>}
                    {withWhom(m)}
                  </span>
                  <span className="shrink-0 text-xs text-ink3">{mailTime(m.received_at)}</span>
                </span>
                <span
                  className={`block truncate text-sm ${m.unread ? "font-semibold text-ink" : "text-ink2"}`}
                >
                  {subjectWords(m.subject)}
                </span>
                {m.snippet && <span className="block truncate text-xs text-ink3">{m.snippet}</span>}
                {(where || marks || labels.length > 0 || tags.length > 0) && (
                  <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-ink2">
                    {mixed && color && <AccountDot color={color} />}
                    {where && (
                      // The account's colour says as much, so its address gives way first.
                      <span className="min-w-0 shrink-[99] truncate">
                        <span className="sr-only">In </span>
                        {where}
                      </span>
                    )}
                    {labels.length > 0 && (
                      <span
                        title={labels.join(", ")}
                        className="min-w-0 truncate rounded-full border border-ink4 px-1.5 text-ink3"
                      >
                        <span className="sr-only">Labels: </span>
                        {labels.map(folderEnd).join(", ")}
                      </span>
                    )}
                    {tags.length > 0 && (
                      <span
                        title={tags.map((t) => t.name).join(", ")}
                        className="max-w-[60%] shrink-0 truncate rounded-full bg-accent-soft px-1.5 text-ink"
                      >
                        <span className="sr-only">Tags: </span>
                        {tags.map((t) => t.name).join(", ")}
                      </span>
                    )}
                    <span className="ml-auto shrink-0 text-ink3">{marks}</span>
                  </span>
                )}
              </button>
              {folder && (
                <Button
                  size="xs"
                  title={folder.title}
                  aria-label={`Move ${subjectWords(m.subject)} to ${folder.name}`}
                  onClick={() => p.onFile(m)}
                  className="max-w-[8rem] shrink-0 self-center truncate"
                >
                  To {folderEnd(folder.name)}
                </Button>
              )}
            </div>
          </li>
        );
      })}
      {p.more && (
        <li className="p-3 text-center">
          <Button variant="tertiary" size="sm" disabled={p.loadingMore} onClick={p.onMore}>
            {p.loadingMore ? "Loading…" : "Show older mail"}
          </Button>
        </li>
      )}
    </ul>
  );
}
