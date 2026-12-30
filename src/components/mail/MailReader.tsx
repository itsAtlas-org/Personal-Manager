// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One mail, as plain words. Nothing a sender wrote is markup here: the text is split into strings, a
// web address that stands in it links to exactly itself, and a link that hid its address behind other
// words is listed under the mail with where it really goes.

import type { ReactNode } from "react";
import { formatBytes, formatWhen } from "../../lib/format";
import {
  labelsToShow,
  MAIL_PROVIDER,
  partyName,
  partyWords,
  subjectWords,
  textPieces,
} from "../../lib/mail";
import { starWord } from "../../lib/mailFolders";
import { personCircleBackground, personInitials } from "../../lib/people";
import type { MailAccount, MailParty, OpenedMail } from "../../lib/types";
import { Button, Callout } from "../ui";
import { AccountDot } from "./MailBoxes";

const LINK =
  "[overflow-wrap:anywhere] text-accent-text underline underline-offset-2 hover:brightness-110";

const Chip = ({ children }: { children: ReactNode }) => (
  <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-ink4 px-2 py-0.5 text-xs text-ink3">
    {children}
  </span>
);

const People = ({ label, list }: { label: string; list: readonly MailParty[] }) =>
  list.length === 0 ? null : (
    <p className="break-words text-xs text-ink3">
      {label} {list.map(partyWords).join(", ")}
    </p>
  );

interface Props {
  opened: OpenedMail;
  /** The account it came to, and that account's colour. */
  account: MailAccount | undefined;
  color: string;
  /** The buttons that file it. */
  actions?: ReactNode;
  onUnread: () => void;
  /** Ask the server for its text again. */
  onRetry: () => void;
}

export function MailReader({ opened, account, color, actions, onUnread, onRetry }: Props) {
  const { mail, no_text } = opened;
  const { row } = mail;
  const there = account ? MAIL_PROVIDER[account.provider] : "your mailbox";
  return (
    <article className="flex flex-col gap-5 p-6" data-help="mail-open">
      <header className="flex flex-col gap-3">
        <h2 className="pm-person-name break-words font-head text-xl font-semibold text-ink">
          {subjectWords(row.subject)}
        </h2>
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip>
            <AccountDot color={color} />
            <span className="min-w-0 truncate">{account?.address}</span>
          </Chip>
          <Chip>{row.folder}</Chip>
          {labelsToShow(row, true, null).map((label) => (
            <Chip key={label}>{label}</Chip>
          ))}
          {row.flagged && <Chip>{starWord(account?.provider)}</Chip>}
          {row.answered && <Chip>Replied</Chip>}
          {/* Not for a mail that was read at the server: PM can't make that unread. */}
          {!row.read_there && (
            <Button size="xs" variant="tertiary" onClick={onUnread}>
              Mark unread
            </Button>
          )}
        </div>
        {actions}
      </header>
      <div className="flex gap-3">
        <span
          aria-hidden
          style={{ background: personCircleBackground(row.from.address || row.from.name) }}
          className="pm-people-circle grid h-10 w-10 shrink-0 place-items-center rounded-full text-sm font-semibold text-ink"
        >
          {personInitials(partyName(row.from))}
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
            <span className="min-w-0 break-words">
              <span className="font-semibold text-ink">{partyName(row.from)}</span>
              {/* A name can say anything; the address is what it was sent from. */}
              {row.from.name && row.from.address && (
                <span className="break-all text-ink3"> {row.from.address}</span>
              )}
            </span>
            <span className="text-xs text-ink3">{formatWhen(row.received_at)}</span>
          </p>
          <People label="To" list={mail.to} />
          <People label="Cc" list={mail.cc} />
        </div>
      </div>
      {no_text !== null ? (
        <Callout>
          <p>PM couldn&rsquo;t get the text of this mail. {no_text}</p>
          <Button className="mt-2" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </Callout>
      ) : mail.text ? (
        <div className="whitespace-pre-wrap break-words text-[0.9375rem] leading-relaxed text-ink2">
          {textPieces(mail.text).map((piece, i) =>
            piece.href ? (
              <a key={i} href={piece.href} target="_blank" rel="noreferrer" className={LINK}>
                {piece.text}
              </a>
            ) : (
              piece.text
            ),
          )}
        </div>
      ) : (
        <p className="text-sm text-ink3">This mail has no text.</p>
      )}
      {mail.cut && (
        <p className="text-xs text-ink3">
          This mail is very long, so PM shows only its start. The rest is in {there}.
        </p>
      )}
      {mail.files.length > 0 && (
        <section aria-label="Attached files" className="flex flex-col gap-1">
          <h3 className="text-xs font-semibold text-ink3">Attached files</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-ink2">
            {mail.files.map((f, i) => (
              <li key={i} className="break-all">
                {f.name} <span className="text-xs text-ink3">{formatBytes(f.size)}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-ink3">Open them in {there} for now.</p>
        </section>
      )}
      {mail.links.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-ink3">
            Links in this mail ({mail.links.length})
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0 text-xs">
            {mail.links.map((l, i) => (
              <li key={i}>
                {l.words && <span className="block break-words text-ink2">{l.words}</span>}
                <a href={l.url} target="_blank" rel="noreferrer" className={LINK}>
                  {l.url}
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}
