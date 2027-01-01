// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail tab's list: one row a mail, newest first, under the day it came. In a list that mixes
// accounts every row says which inbox it came to, in words beside the account's colour. The circle of a
// row picks it, for what is done to several mails at once (MailPicked.tsx).

import { useRef, type KeyboardEvent, type MouseEvent } from "react";
import {
  dayHeading,
  labelsToShow,
  mailTime,
  partyName,
  subjectWords,
  whereWords,
} from "../../lib/mail";
import { folderEnd, starWord } from "../../lib/mailFolders";
import { talkers, together, type MailLine } from "../../lib/mailStacks";
import { personCircleBackground, personInitials } from "../../lib/people";
import type { MailAccount, MailRow } from "../../lib/types";
import { PANE_LAYER } from "../../lib/streamWindow";
import { Button, cn } from "../ui";
import { ChevronDownIcon } from "../ui/ActionIcons";
import { AccountDot } from "./MailBoxes";
import { say, sayAs, sayCommas, sayCount } from "../../kit/lib/words";

/** The one the mail is with: its sender, or whom the person wrote to. */
const other = (m: MailRow) => m.to[0] ?? m.from;
const withWhom = (m: MailRow) =>
  m.to.length > 0 ? say("To {join}", { join: sayCommas(m.to.map(partyName)) }) : partyName(m.from);

/** What is worth knowing of a mail before it is open. */
const marksOf = (m: MailRow, account?: MailAccount) =>
  sayCommas(
    [
      m.flagged ? starWord(account?.provider) : "",
      m.answered ? say("Replied") : "",
      m.files > 0 ? sayCount(m.files, "{n} file", "{n} files") : "",
    ].filter(Boolean),
  );

/** A row's circle: who the mail is with, and pressed, the mail is picked. A check stands in it then, and
 *  already when it is pointed at. */
function Pick({
  row,
  on,
  onPick,
}: {
  row: MailRow;
  on: boolean;
  onPick: (range: boolean) => void;
}) {
  const whose = other(row);
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={say("Select {subject}", { subject: subjectWords(row.subject) })}
      title={say("Select")}
      data-help="mail-select"
      style={on ? undefined : { background: personCircleBackground(whose.address || whose.name) }}
      onClick={(e) => onPick(e.shiftKey)}
      className={cn(
        "group/pick mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-semibold",
        on ? "bg-accent text-accent-ink" : "pm-people-circle text-ink",
      )}
    >
      {!on && (
        <span className="group-hover/pick:hidden group-focus-visible/pick:hidden">
          {personInitials(partyName(whose))}
        </span>
      )}
      <span
        aria-hidden
        className={cn(
          "text-base",
          !on && "hidden group-hover/pick:block group-focus-visible/pick:block",
        )}
      >
        ✓
      </span>
    </button>
  );
}

interface Props {
  lines: readonly MailLine[];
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
  onFile: (line: MailLine) => void;
  onOpen: (line: MailLine) => void;
  picked: ReadonlySet<number>;
  /** Pick a row or let go of it; with `range`, all from the last one to this. */
  onPick: (line: MailLine, range: boolean) => void;
  /** Show the mails of a conversation under it, or fold them away. */
  onUnfold: (line: MailLine) => void;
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

  /** As in any list of files: with Ctrl or Shift held a press picks. */
  function press(e: MouseEvent, line: MailLine) {
    if (e.shiftKey || e.ctrlKey || e.metaKey) p.onPick(line, e.shiftKey);
    else p.onOpen(line);
  }

  let day = "";
  return (
    <ul
      ref={list}
      aria-label={say("Messages")}
      data-help="mail-list"
      onKeyDown={onKeyDown}
      className={cn("m-0 min-h-0 flex-1 list-none overflow-y-auto p-0", PANE_LAYER)}
    >
      {p.lines.map((line) => {
        const m = together(line);
        const n = line.stack.length;
        const on = line.stack.some((one) => one.id === p.openId);
        const picked = line.stack.every((one) => p.picked.has(one.id));
        const heading = dayHeading(m.received_at, p.now);
        // The older mails of an open conversation stand under it, whatever day they came.
        const newDay = !line.under && heading !== day;
        if (!line.under) day = heading;
        const where = whereWords(m, p.oneAccount ? [] : p.accounts, p.withFolder);
        const mixed = !p.oneAccount && p.accounts.length > 1;
        const color = p.colors.get(m.source_id);
        // Not every look's font has a real bold, so what was read also steps back, and so does its ground
        // (`pm-mail-row`).
        const weight = m.unread ? "pm-mail-unread text-ink" : "text-ink2";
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
              data-unread={m.unread ? "" : undefined}
              data-picked={picked ? "" : undefined}
              className={cn(
                "pm-people-row pm-mail-row flex items-start gap-3 border-b border-border py-2.5 pr-4",
                line.under ? "pl-10" : "pl-4",
                on || picked ? "bg-accent-soft" : "hover:bg-surface",
              )}
            >
              <Pick row={m} on={picked} onPick={(range) => p.onPick(line, range)} />
              <button
                type="button"
                data-mail-main={m.id}
                aria-current={on ? "true" : undefined}
                onClick={(e) => press(e, line)}
                className="min-w-0 flex-1 text-left"
              >
                <span className="flex items-baseline gap-2">
                  {m.unread && (
                    <span
                      aria-hidden
                      className="h-2 w-2 shrink-0 self-center rounded-full bg-accent"
                    />
                  )}
                  <span className={cn("min-w-0 flex-1 truncate text-sm", weight)}>
                    {m.unread && <span className="sr-only">{say("Unread,")} </span>}
                    {n > 1 ? talkers(line.stack) : withWhom(m)}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 text-xs",
                      m.unread ? "font-bold text-ink" : "text-ink3",
                    )}
                  >
                    {mailTime(m.received_at)}
                  </span>
                </span>
                <span className={cn("block truncate text-sm", weight)}>
                  {subjectWords(m.subject)}
                </span>
                {m.snippet && (
                  <span
                    className={cn("block truncate text-xs", m.unread ? "text-ink2" : "text-ink3")}
                  >
                    {m.snippet}
                  </span>
                )}
                {(where || marks || labels.length > 0 || tags.length > 0) && (
                  <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-ink2">
                    {mixed && color && <AccountDot color={color} />}
                    {where && (
                      // The account's colour says as much, so its address gives way first.
                      <span className="min-w-0 shrink-[99] truncate">
                        <span className="sr-only">{sayAs("in a folder", "In")} </span>
                        {where}
                      </span>
                    )}
                    {labels.length > 0 && (
                      <span
                        title={sayCommas(labels)}
                        className="min-w-0 truncate rounded-full border border-ink4 px-1.5 text-ink3"
                      >
                        <span className="sr-only">{say("Labels:")} </span>
                        {sayCommas(labels.map(folderEnd))}
                      </span>
                    )}
                    {tags.length > 0 && (
                      <span
                        title={sayCommas(tags.map((t) => t.name))}
                        className="max-w-[60%] shrink-0 truncate rounded-full bg-accent-soft px-1.5 text-ink"
                      >
                        <span className="sr-only">{say("Tags:")} </span>
                        {sayCommas(tags.map((t) => t.name))}
                      </span>
                    )}
                    <span className="ml-auto shrink-0 text-ink3">{marks}</span>
                  </span>
                )}
              </button>
              {line.of > 1 && (
                <button
                  type="button"
                  aria-expanded={line.open}
                  aria-label={say("The {of} mails of {subject}", {
                    of: line.of,
                    subject: subjectWords(m.subject),
                  })}
                  title={
                    line.open
                      ? say("Fold this conversation")
                      : say("{of} mails in this conversation", { of: line.of })
                  }
                  data-help="mail-stack"
                  onClick={() => p.onUnfold(line)}
                  className="flex min-h-[var(--tap-min,24px)] shrink-0 items-center gap-0.5 rounded-full border border-ink4 px-1.5 text-xs text-ink2 hover:bg-surface hover:text-ink"
                >
                  {line.of}
                  <span className={line.open ? "rotate-180" : undefined}>
                    <ChevronDownIcon />
                  </span>
                </button>
              )}
              {folder && (
                <Button
                  size="xs"
                  title={folder.title}
                  aria-label={sayCount(
                    n,
                    "Move {subject} to {name}",
                    "Move the {n} mails of {subject} to {name}",
                    { subject: subjectWords(m.subject), name: folder.name },
                  )}
                  onClick={() => p.onFile(line)}
                  className="max-w-[8rem] shrink-0 self-center truncate"
                >
                  {say("To {name}", { name: folderEnd(folder.name) })}
                </Button>
              )}
            </div>
          </li>
        );
      })}
      {p.more && (
        <li className="p-3 text-center">
          <Button variant="tertiary" size="sm" disabled={p.loadingMore} onClick={p.onMore}>
            {p.loadingMore ? say("Loading…") : say("Show older mail")}
          </Button>
        </li>
      )}
    </ul>
  );
}
