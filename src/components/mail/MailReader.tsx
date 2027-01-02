// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One mail. Its words are there at once, out of PM's copy; how its sender made it comes a moment later
// from the mailbox (MailPage.tsx) and takes their place. Nothing a sender wrote is markup here: the words
// are split into strings, a web address that stands in them links to exactly itself, and a link that hid
// its address behind other words is listed under them with where it really goes.

import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { openContextMenu } from "../../lib/contextMenu";
import { formatWhen } from "../../lib/format";
import {
  labelsToShow,
  MAIL_PROVIDER,
  partyName,
  partyWords,
  subjectWords,
  textPieces,
} from "../../lib/mail";
import { linksIn, siteOf, siteOfAddress } from "../../lib/mailPage";
import { folderEnd, starWord } from "../../lib/mailFolders";
import { personCircleBackground, personInitials } from "../../lib/people";
import { PANE_LAYER } from "../../lib/streamWindow";
import type { MailAccount, MailDraftKind, MailParty, MailTag, OpenedMail } from "../../lib/types";
import { Button, Callout, cn, IconButton } from "../ui";
import {
  FormattedIcon,
  ForwardIcon,
  ReplyAllIcon,
  ReplyIcon,
  UnreadIcon,
  WordsIcon,
} from "../ui/ActionIcons";
import { openLinkMenu } from "./linkMenu";
import { AccountDot } from "./MailBoxes";
import { MailFiles } from "./MailFiles";
import { MailPage } from "./MailPage";
import { MailWarnings } from "./MailWarnings";
import { lookalikeLines, LookalikesHere, useLookalikes } from "./useLookalikes";
import { useMailPage } from "./useMailPage";
import { say, sayAs, sayCommas } from "../../kit/lib/words";

const LINK =
  "[overflow-wrap:anywhere] text-accent-text underline underline-offset-2 hover:brightness-110";

const Chip = ({ title, children }: { title?: string; children: ReactNode }) => (
  <span
    title={title}
    className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-ink4 px-2 py-0.5 text-xs text-ink3"
  >
    {children}
  </span>
);

const People = ({ label, list }: { label: string; list: readonly MailParty[] }) =>
  list.length === 0 ? null : (
    <p className="break-words text-xs text-ink3">
      {label} {sayCommas(list.map(partyWords))}
    </p>
  );

/** A folder or label by the end of its name, the whole of it when pointed at. */
const FolderChip = ({ name }: { name: string }) => {
  const end = folderEnd(name);
  return <Chip title={end === name ? undefined : name}>{end}</Chip>;
};

/** A tag of the person's, filled in where a folder is only drawn round. */
const TagChip = ({ tag, onOff }: { tag: MailTag; onOff: () => void }) => (
  <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full bg-accent-soft py-0.5 pl-2 pr-1 text-xs text-ink">
    <span className="min-w-0 truncate">
      <span className="sr-only">{say("Tag:")} </span>
      {tag.name}
    </span>
    <button
      type="button"
      aria-label={say("Take the tag {name} off", { name: tag.name })}
      title={say("Take it off")}
      onClick={onOff}
      className="grid h-4 w-4 shrink-0 place-items-center rounded-full text-ink3 hover:bg-surface hover:text-ink"
    >
      <span aria-hidden>×</span>
    </button>
  </span>
);

/** What to do with the mail's pictures from the web. Fetching them can tell the sender it was opened.
 *  Nothing once they always show: the way back is in the mail's ⋯ menu. */
function WebPictures({
  page,
  from,
  onAlways,
}: {
  page: ReturnType<typeof useMailPage>;
  from: string;
  onAlways: () => void;
}) {
  const may = page.look?.web_pictures;
  if (may === "always") return null;
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 text-xs text-ink3"
      data-help="mail-pictures"
      aria-live="polite"
    >
      {may === "never" ? (
        say("Pictures from the web are off in Spam.")
      ) : (
        <>
          {!page.pressed && (
            <Button size="xs" onClick={() => void page.showPictures()}>
              {say("Show pictures")}
            </Button>
          )}
          {page.fetching ? say("Getting the pictures…") : ""}
          <Button
            size="xs"
            variant="tertiary"
            onClick={() => {
              if (!page.pressed) void page.showPictures();
              onAlways();
            }}
          >
            {say("Always show pictures from {from}", { from })}
          </Button>
        </>
      )}
    </div>
  );
}

interface Props {
  opened: OpenedMail;
  /** Another mail was pressed and takes this one's place in a moment. */
  leaving?: boolean;
  /** The account it came to, and that account's colour. */
  account: MailAccount | undefined;
  color: string;
  /** Answer it or hand it on. Left out for a mail that isn't finished itself. */
  onWrite?: (kind: MailDraftKind) => void;
  /** It has more people on it than the person and its sender. */
  others: boolean;
  /** Take a tag off it. */
  onUntag: (tag: MailTag) => void;
  /** The buttons that file it, on the row of what it is. */
  actions?: ReactNode;
  /** Show the words alone, and change that. */
  wordsOnly: boolean;
  onWordsOnly: (only: boolean) => void;
  onUnread: () => void;
  /** Ask the server for its text again. */
  onRetry: () => void;
}

export function MailReader({
  opened,
  leaving = false,
  account,
  color,
  onWrite,
  others,
  onUntag,
  actions,
  wordsOnly,
  onWordsOnly,
  onUnread,
  onRetry,
}: Props) {
  const { mail, no_text } = opened;
  const { row } = mail;
  const there = account ? MAIL_PROVIDER[account.provider] : say("your mailbox");
  const page = useMailPage(row.id, !wordsOnly);
  const { look } = page;
  const from = siteOfAddress(row.from.address);
  const linked = useMemo(
    () =>
      (look
        ? linksIn(look.nodes)
        : [...textPieces(mail.text ?? "").map((p) => p.href), ...mail.links.map((l) => l.url)]
      ).flatMap((to) => siteOf(to) ?? []),
    [look, mail],
  );
  const found = useLookalikes(from ? [from, ...linked] : linked);
  const linkMenu = (e: MouseEvent) => openLinkMenu(e, found);
  const [problem, setProblem] = useState<string | null>(null);
  const always = (on: boolean) => {
    setProblem(null);
    page.setAlways(on).catch((e) => setProblem(String(e)));
  };
  return (
    <article
      className={cn("flex flex-col gap-5 p-6", PANE_LAYER)}
      data-help="mail-open"
      // A press now was meant for the mail that is on its way, and would be done to this one. Nor does a
      // link in it open: the page that stops it from moving PM's own window doesn't hear of the press.
      onClickCapture={
        leaving
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
            }
          : undefined
      }
    >
      <header className="flex flex-col gap-3">
        <h2 className="pm-person-name break-words font-head text-xl font-semibold text-ink">
          {subjectWords(row.subject)}
        </h2>
        {/* One row where there is room for it: the address gives way first, then the buttons go under. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-1.5">
            <span className="flex min-w-0 max-w-full items-center gap-1.5">
              <Chip title={account?.address}>
                <AccountDot color={color} />
                <span className="min-w-0 truncate">{account?.address}</span>
              </Chip>
              <span className="flex max-w-[70%] shrink-0">
                <FolderChip name={row.folder} />
              </span>
            </span>
            {labelsToShow(row, true, null).map((label) => (
              <FolderChip key={label} name={label} />
            ))}
            {row.tags.map((tag) => (
              <TagChip key={tag.id} tag={tag} onOff={() => onUntag(tag)} />
            ))}
            {row.flagged && <Chip>{starWord(account?.provider)}</Chip>}
            {row.answered && <Chip>{say("Replied")}</Chip>}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {onWrite && (
              <span className="flex items-center" data-help="mail-write">
                <IconButton label={say("Reply")} onClick={() => onWrite("reply")}>
                  <ReplyIcon />
                </IconButton>
                {others && (
                  <IconButton label={say("Reply to all")} onClick={() => onWrite("reply_all")}>
                    <ReplyAllIcon />
                  </IconButton>
                )}
                <IconButton label={say("Forward")} onClick={() => onWrite("forward")}>
                  <ForwardIcon />
                </IconButton>
              </span>
            )}
            {actions}
            <IconButton label={say("Mark unread")} onClick={onUnread}>
              <UnreadIcon />
            </IconButton>
            {(look || wordsOnly) && (
              <IconButton
                label={wordsOnly ? say("Show formatting") : say("Words only")}
                onClick={() => onWordsOnly(!wordsOnly)}
              >
                {wordsOnly ? <FormattedIcon /> : <WordsIcon />}
              </IconButton>
            )}
            {look && look.on_the_web.length > 0 && look.web_pictures === "always" && (
              <IconButton
                label={say("More for this mail")}
                aria-haspopup="menu"
                onClick={(e) =>
                  openContextMenu(e, say("More for this mail"), [
                    {
                      label: say("Ask before showing pictures from {from}", {
                        from: partyName(row.from),
                      }),
                      onSelect: () => always(false),
                    },
                  ])
                }
              >
                ⋯
              </IconButton>
            )}
          </div>
        </div>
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
          <People label={sayAs("who gets it", "To")} list={mail.to} />
          <People label={say("Cc")} list={mail.cc} />
        </div>
      </div>
      <MailWarnings lines={lookalikeLines(found, from, linked)} />
      {look && look.on_the_web.length > 0 && (
        <WebPictures page={page} from={partyName(row.from)} onAlways={() => always(true)} />
      )}
      {problem !== null && <Callout as="p">{problem}</Callout>}
      {look ? (
        <LookalikesHere.Provider value={found}>
          <MailPage nodes={look.nodes} sheet={look.sheet} pictures={page.pictures} />
        </LookalikesHere.Provider>
      ) : no_text !== null ? (
        <Callout>
          <p>{say("PM couldn’t get the text of this mail. {noText}", { noText: no_text })}</p>
          <Button className="mt-2" size="sm" onClick={onRetry}>
            {say("Try again")}
          </Button>
        </Callout>
      ) : mail.text ? (
        <div
          className="whitespace-pre-wrap break-words text-[0.9375rem] leading-relaxed text-ink2"
          onContextMenu={linkMenu}
        >
          {textPieces(mail.text ?? "").map((piece, i) =>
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
        <p className="text-sm text-ink3">{say("This mail has no text.")}</p>
      )}
      {page.failed !== null && no_text === null && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-ink3">
          {say("Only the words: the formatting didn’t come. {failed}", { failed: page.failed })}
          <Button size="xs" variant="tertiary" onClick={page.retry}>
            {say("Try again")}
          </Button>
        </p>
      )}
      {!look && mail.cut && (
        <p className="text-xs text-ink3">
          {say("This mail is very long, so PM shows only its start. The rest is in {there}.", {
            there,
          })}
        </p>
      )}
      {mail.files.length > 0 && <MailFiles key={row.id} mail={row.id} files={mail.files} />}
      {/* In the page, each link says where it goes when it is pointed at. */}
      {!look && mail.links.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-ink3">
            {say("Links in this mail ({n})", { n: mail.links.length })}
          </summary>
          <ul
            className="m-0 mt-2 flex list-none flex-col gap-2 p-0 text-xs"
            onContextMenu={linkMenu}
          >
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
