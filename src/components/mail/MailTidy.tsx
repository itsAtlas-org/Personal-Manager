// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tidying up a large inbox (#1497): its mail in piles, each with a folder PM suggests. A pile moves when the
// person presses Move on it, and not before; after that PM goes on by itself, and this can be closed.

import { useEffect, useId, useState } from "react";
import { formatDate, formatNumber } from "../../lib/format";
import {
  leaveMailPile,
  mailTidyMails,
  mailTidyPiles,
  moveMailPile,
  sayToMailMove,
} from "../../lib/ipc";
import { archiveOf, filingFolders, partyName, subjectWords } from "../../lib/mail";
import { folderEnd } from "../../lib/mailFolders";
import type { RuleForm } from "../../lib/mailRules";
import {
  mailsWords,
  movePart,
  moveWords,
  pileName,
  pileWords,
  ruleFrom,
  TIDY_AGES,
} from "../../lib/mailTidy";
import type { MailAccount, MailGlimpse, MailMove, MailPile, MailPiles } from "../../lib/types";
import { Button, Callout, Dialog, Progress, Select, Skeleton } from "../ui";
import { FolderPick } from "./FolderPick";
import { RunHint } from "../mods/TickRow";
import { keepUnmarked, useTickRun } from "../../kit/lib/useTickRun";
import { say } from "../../kit/lib/words";

/** The mails of an open pile that are read at once, as many as Rust gives. */
const PAGE = 100;
/** The finished moves that stand there before one asks for all. */
const DONE = 3;

interface Props {
  /** The accounts PM may file in. */
  accounts: readonly MailAccount[];
  moves: readonly MailMove[];
  onMake: (sourceId: string, name: string) => Promise<number>;
  /** A move began, was stopped or taken back. */
  onChanged: () => Promise<unknown>;
  /** Do the same with new mail. */
  onRule: (rule: RuleForm) => void;
  onClose: () => void;
}

export function MailTidy({ accounts, moves, onMake, onChanged, onRule, onClose }: Props) {
  const [sourceId, setSourceId] = useState(accounts[0]?.source_id ?? "");
  const [days, setDays] = useState<number>(TIDY_AGES[0].days);
  const [look, setLook] = useState<MailPiles | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lookError, setLookError] = useState<string | null>(null);
  const [showLeft, setShowLeft] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [asked, setAsked] = useState(0);
  const account = accounts.find((a) => a.source_id === sourceId);
  const again = () => setAsked((n) => n + 1);

  // Looked at anew for another account or age, and when a move is over: what it left is in the inbox.
  const over = moves.filter((m) => !["moving", "back"].includes(m.state)).length;
  useEffect(() => {
    let late = false;
    mailTidyPiles(sourceId, days)
      .then((found) => {
        if (late) return;
        setLook(found);
        setLookError(null);
      })
      .catch((e) => !late && setLookError(String(e)));
    return () => void (late = true);
  }, [sourceId, days, asked, over]);

  async function act(what: Promise<unknown>) {
    try {
      await what;
      setError(null);
    } catch (e) {
      setError(String(e));
    }
    await onChanged();
    again();
  }

  const done = moves.filter((m) => m.state === "done");
  const shownDone = showDone ? done : done.slice(0, DONE);
  const piles = look?.piles.filter((p) => !p.left) ?? [];
  const left = look?.piles.filter((p) => p.left) ?? [];
  const folderOf = (id: number) => accounts.flatMap((a) => a.folders).find((f) => f.id === id);
  const row = (pile: MailPile) => (
    <Pile
      key={`${sourceId} ${pile.who}`}
      pile={pile}
      account={account}
      onMake={(name) => onMake(sourceId, name)}
      onMove={(folder, mails) =>
        act(
          moveMailPile({
            source_id: sourceId,
            who: pile.who,
            name: pileName(pile),
            folder,
            mails,
          }),
        )
      }
      onLeave={(leave) => void act(leaveMailPile(sourceId, pile.who, leave))}
      onError={setError}
    />
  );

  return (
    <Dialog
      open
      chrome="bar"
      title={say("Tidy up")}
      widthClassName="max-w-3xl"
      helpId="mail-tidy"
      onClose={onClose}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          {accounts.length > 1 && (
            <Select
              aria-label={say("Inbox")}
              className="w-auto"
              value={sourceId}
              onChange={(e) => {
                setLook(null);
                setSourceId(e.target.value);
              }}
            >
              {accounts.map((a) => (
                <option key={a.source_id} value={a.source_id}>
                  {a.address}
                </option>
              ))}
            </Select>
          )}
          <Select
            aria-label={say("Which mail")}
            className="w-auto"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {TIDY_AGES.map((a) => (
              <option key={a.days} value={a.days}>
                {a.words}
              </option>
            ))}
          </Select>
        </div>
        {(error ?? lookError) !== null && <Callout>{error ?? lookError}</Callout>}
        {moves.length > 0 && (
          <ul aria-label={say("On the way")} className="m-0 flex list-none flex-col p-0">
            {[...moves.filter((m) => m.state !== "done"), ...shownDone].map((move) => {
              const folder = folderOf(move.folder);
              const rule = folder && ruleFrom(move, { id: folder.id, name: folder.name });
              return (
                <Move
                  key={move.id}
                  move={move}
                  folder={folderWords(folder?.name)}
                  onSay={(saying) => void act(sayToMailMove(move.id, saying))}
                  onRule={rule && folder.role === "other" ? () => onRule(rule) : undefined}
                />
              );
            })}
          </ul>
        )}
        {done.length > shownDone.length && (
          <Button
            size="sm"
            variant="tertiary"
            className="self-start"
            onClick={() => setShowDone(true)}
          >
            {say("Show all {n} that were moved", { n: done.length })}
          </Button>
        )}
        {look === null ? (
          lookError === null && <Skeleton className="h-10 w-full" />
        ) : (
          <>
            {piles.length === 0 ? (
              <p className="text-sm text-ink3">{say("Nothing here to tidy.")}</p>
            ) : (
              <ul aria-label={say("Groups of mail")} className="m-0 flex list-none flex-col p-0">
                {piles.map(row)}
              </ul>
            )}
            {look.rest > 0 && (
              <p className="text-xs text-ink3">
                {say("{rest} in no group. They stay in the inbox.", {
                  rest: mailsWords(look.rest),
                })}
              </p>
            )}
            {left.length > 0 && (
              <div className="flex flex-col items-start gap-2">
                <Button
                  size="sm"
                  variant="tertiary"
                  aria-expanded={showLeft}
                  onClick={() => setShowLeft((on) => !on)}
                >
                  {showLeft
                    ? say("Hide the {n} you left", { n: left.length })
                    : say("Show the {n} you left", { n: left.length })}
                </Button>
                {showLeft && (
                  <ul
                    aria-label={say("Left alone")}
                    className="m-0 flex w-full list-none flex-col p-0"
                  >
                    {left.map(row)}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

const folderWords = (name: string | undefined) => (name ? folderEnd(name) : say("its folder"));

function Move(p: {
  move: MailMove;
  folder: string;
  onSay: (saying: "stop" | "go_on" | "take_back" | "close") => void;
  onRule?: () => void;
}) {
  const { move } = p;
  const id = useId();
  const goes = move.state === "moving" || move.state === "back";
  const words = moveWords(move, p.folder);
  const button = (label: string, onClick: () => void) => (
    <Button size="sm" variant="tertiary" aria-describedby={id} onClick={onClick}>
      {label}
    </Button>
  );
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-3">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <p id={id} className="break-words text-sm font-medium text-ink">
          {move.name}
        </p>
        <p role="status" className="text-xs text-ink3">
          {words}
        </p>
        {goes && (
          <Progress
            value={movePart(move)}
            label={say("Moving {name}", { name: move.name })}
            valueText={words}
          />
        )}
        {move.trouble && <p className="break-words text-xs text-ink2">{move.trouble}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {move.state === "moving" && button(say("Stop"), () => p.onSay("stop"))}
        {move.state.endsWith("stopped") && button(say("Go on"), () => p.onSay("go_on"))}
        {move.state === "done" && p.onRule && button(say("Do this with new mail too"), p.onRule)}
        {(move.state === "done" || move.state === "stopped") &&
          move.moved > 0 &&
          button(say("Undo"), () => p.onSay("take_back"))}
        {!goes && button(say("Close"), () => p.onSay("close"))}
      </div>
    </li>
  );
}

function Pile(p: {
  pile: MailPile;
  account: MailAccount | undefined;
  onMake: (name: string) => Promise<number>;
  onMove: (folder: number, mails: number[]) => Promise<void>;
  onLeave: (leave: boolean) => void;
  onError: (why: string) => void;
}) {
  const { pile, account } = p;
  const [picked, setPicked] = useState<{ id: number; name: string } | null>(null);
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const name = pileName(pile);
  const archive = archiveOf(account);
  const folders = [
    ...(archive ? [archive] : []),
    ...filingFolders(account).filter((f) => f.id !== archive?.id),
  ];
  const to = picked ?? folders.find((f) => f.id === pile.folder) ?? null;
  // A new folder is made when the pile goes there.
  const fresh = to === null && pile.new_folder !== "" ? pile.new_folder : null;
  const mails = pile.mails.filter((m) => !off.has(m));

  async function move() {
    setBusy(true);
    try {
      const folder = to?.id ?? (fresh === null ? null : await p.onMake(fresh));
      if (folder !== null) await p.onMove(folder, mails);
    } catch (e) {
      p.onError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="border-b border-border py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-mails`}
          onClick={() => setOpen((on) => !on)}
          className="flex min-w-0 flex-1 basis-56 flex-col rounded-[var(--radius-sm)] text-left"
        >
          <span id={id} className="max-w-full break-words text-sm font-medium text-ink">
            {name} <span className="font-normal text-ink3">{mailsWords(pile.mails.length)}</span>
          </span>
          <span className="text-xs text-ink3">{pileWords(pile)}</span>
        </button>
        <div className="flex max-w-full flex-wrap items-center gap-1.5">
          <FolderPick
            label={
              to
                ? folderWords(to.name)
                : fresh
                  ? say("New folder {fresh}", { fresh })
                  : say("Pick a folder")
            }
            ariaLabel={say("Folder for {name}: {x}", {
              name,
              x: to?.name ?? (fresh ? say("new, {name}", { name: fresh }) : say("none yet")),
            })}
            folders={folders}
            likely={pile.folder === null ? [] : [pile.folder]}
            onPick={setPicked}
            onMake={p.onMake}
          />
          <Button
            size="sm"
            variant="primary"
            aria-describedby={id}
            disabled={busy || mails.length === 0 || (to === null && fresh === null)}
            onClick={() => void move()}
          >
            {say("Move {n}", { n: formatNumber(mails.length) })}
          </Button>
          <Button
            size="sm"
            variant="tertiary"
            aria-describedby={id}
            onClick={() => p.onLeave(!pile.left)}
          >
            {pile.left ? say("Show again") : say("Leave")}
          </Button>
        </div>
      </div>
      <div id={`${id}-mails`}>
        {open && (
          <Mails
            ids={pile.mails}
            off={off}
            onTick={(mails, on) =>
              setOff((was) => {
                const next = new Set(was);
                for (const mail of mails)
                  if (on) next.delete(mail);
                  else next.add(mail);
                return next;
              })
            }
          />
        )}
      </div>
    </li>
  );
}

/** The mails of an open pile, each with a tick for whether it goes. */
function Mails(p: {
  ids: readonly number[];
  off: ReadonlySet<number>;
  onTick: (mails: readonly number[], on: boolean) => void;
}) {
  const [shown, setShown] = useState(PAGE);
  const [mails, setMails] = useState<MailGlimpse[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wanted = p.ids.slice(0, shown).join(" ");
  const run = useTickRun(
    (mails ?? []).map((m) => m.id),
    p.onTick,
  );
  useEffect(() => {
    let late = false;
    const ids = wanted.split(" ").filter(Boolean).map(Number);
    const parts = Array.from({ length: Math.ceil(ids.length / PAGE) }, (_, n) =>
      mailTidyMails(ids.slice(n * PAGE, (n + 1) * PAGE)),
    );
    Promise.all(parts)
      .then((found) => !late && setMails(found.flat()))
      .catch((e) => !late && setError(String(e)));
    return () => void (late = true);
  }, [wanted]);

  if (error !== null) return <Callout className="mt-2">{error}</Callout>;
  if (mails === null) return <Skeleton className="mt-2 h-10 w-full" />;
  return (
    <div className="mt-2 flex flex-col items-start gap-2 pl-4">
      <RunHint of={mails.length} />
      <ul className="m-0 flex w-full list-none flex-col p-0">
        {mails.map((m) => (
          <li key={m.id}>
            <label
              onMouseDown={keepUnmarked}
              className="flex items-center gap-3 py-1 text-xs text-ink2"
            >
              <input
                type="checkbox"
                className="pm-check h-4 w-4 shrink-0"
                checked={!p.off.has(m.id)}
                onChange={(e) => run.tick(e, m.id, e.target.checked)}
              />
              <span className="w-36 shrink-0 truncate">{partyName(m.from)}</span>
              <span className="min-w-0 flex-1 truncate text-ink">{subjectWords(m.subject)}</span>
              <span className="shrink-0 text-ink3">{formatDate(m.received_at)}</span>
            </label>
          </li>
        ))}
      </ul>
      {p.ids.length > shown && (
        <Button size="xs" variant="tertiary" onClick={() => setShown((n) => n + PAGE)}>
          {say("Show more")}
        </Button>
      )}
    </div>
  );
}
