// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Writing a mail, and the question before it goes. What is written is kept as a draft in PM while it is
// typed. Sending takes two presses (#1494, INVARIANTS.md I-47): the first shows what Rust would send, from
// whom, to everybody one by one and every word; the second sends exactly that. Nothing here skips the
// first, and a mail that didn't go stays a draft until the person tries again.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  decideMailDraft,
  discardMailDraft,
  lookAtMailDraft,
  mailDrafts,
  saveMailDraft,
  sendMailDraft,
} from "../../lib/ipc";
import { MAIL_PROVIDER, partyWords, subjectWords } from "../../lib/mail";
import { editOf, isUntouched, KIND_WORDS } from "../../lib/mailDraft";
import type {
  MailAccount,
  MailDraft,
  MailDraftEdit,
  MailLookOver,
  MailParty,
  MailSendOutcome,
} from "../../lib/types";
import { Button, Callout, Input, Select, Textarea } from "../ui";
import { DraftFiles, FileWords } from "./DraftFiles";
import { Recipients } from "./Recipients";
import { TurnOnSending } from "./TurnOnSending";
import { useDraftFiles } from "./useDraftFiles";
import { WriteHelp } from "./WriteHelp";
import { say, sayAs, sayCount } from "../../kit/lib/words";

/** How long after the last key a draft is kept. */
const SAVE_AFTER_MS = 800;

type Line = "to" | "cc" | "bcc";

interface Props {
  draft: MailDraft;
  accounts: readonly MailAccount[];
  /** The assistant is on, and helps to write. */
  helps?: boolean;
  /** What it is to write at once, from the Focus box. */
  ask?: string;
  /** The account that the mail it answers lies in, where PM shows it. */
  answersIn?: string;
  /** Close it. `said` is what became of the mail, for the line above the reader. */
  onClose: (said?: string) => void;
  /** What is kept of the drafts changed. */
  onChanged: () => void;
}

const One = ({ label, list, added }: { label: string; list: MailParty[]; added: string[] }) =>
  list.length === 0 ? null : (
    <>
      <dt className="text-xs text-ink3">{label}</dt>
      <dd className="m-0">
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {list.map((p) => (
            <li key={p.address} className="break-all text-sm text-ink">
              {partyWords(p)}
              {added.includes(p.address.toLowerCase()) && (
                <span className="ml-2 text-xs font-semibold text-st-due">
                  {say("wasn’t on the mail you answer")}
                </span>
              )}
            </li>
          ))}
        </ul>
      </dd>
    </>
  );

/** The last look: everything that goes out, as Rust would send it. */
function LookOver({
  look,
  left,
  sending,
  onSend,
  onBack,
}: {
  look: MailLookOver;
  /** How many files of a mail that is handed on stay behind. */
  left: number;
  sending: boolean;
  onSend: () => void;
  onBack: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  // Not on Send: an Enter still being pressed must not send it.
  useEffect(() => title.current?.focus(), []);
  const people = look.to.length + look.cc.length + look.bcc.length;
  return (
    <section
      aria-label={say("Before it goes")}
      className="flex flex-col gap-4 p-6"
      data-help="mail-send-check"
    >
      <h2
        ref={title}
        tabIndex={-1}
        className="font-head text-xl font-semibold text-ink outline-none"
      >
        {sayCount(people, "Send this to one person?", "Send this to {n} people?")}
      </h2>
      <dl className="m-0 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2">
        <One label={sayAs("who sent it", "From")} list={[look.from]} added={[]} />
        <One label={sayAs("who gets it", "To")} list={look.to} added={look.added} />
        <One label={say("Cc")} list={look.cc} added={look.added} />
        <One label={say("Blind copy")} list={look.bcc} added={look.added} />
        <dt className="text-xs text-ink3">{say("Subject")}</dt>
        <dd className="m-0 break-words text-sm font-semibold text-ink">
          {subjectWords(look.subject)}
        </dd>
        {look.files.length > 0 && (
          <>
            <dt className="text-xs text-ink3">{sayCount(look.files.length, "File", "Files")}</dt>
            <dd className="m-0">
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm text-ink">
                {look.files.map((f) => (
                  <li key={f.id}>
                    <FileWords file={f} />
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>
      {left > 0 && (
        <p className="text-sm font-semibold text-st-due">
          {sayCount(left, "Its file doesn’t go along.", "Its {n} files don’t go along.")}
        </p>
      )}
      <div className="whitespace-pre-wrap break-words rounded-[var(--radius-sm)] border border-border2 p-4 text-[0.9375rem] leading-relaxed text-ink2">
        {look.words || <span className="text-ink3">{say("This mail has no text.")}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={sending} onClick={onSend}>
          {sending ? say("Sending…") : say("Send")}
        </Button>
        <Button disabled={sending} onClick={onBack}>
          {say("Back")}
        </Button>
      </div>
    </section>
  );
}

/** A mail that may have gone out: the person looks in Sent and says. */
function Unsure({
  draft,
  there,
  onDecide,
  onClose,
}: {
  draft: MailDraft;
  there: string;
  onDecide: (went: boolean) => void;
  onClose: () => void;
}) {
  return (
    <section aria-label={say("Not sure it went")} className="flex flex-col items-start gap-3 p-6">
      <h2 className="font-head text-xl font-semibold text-ink">
        {subjectWords(draft.subject.trim())}
      </h2>
      <p className="text-sm text-ink2">
        {say(
          "PM lost the connection while this was going out, so it may have been sent. Look in Sent in {there} before you send it again.",
          { there },
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => onDecide(true)}>
          {say("It was sent")}
        </Button>
        <Button onClick={() => onDecide(false)}>{say("It wasn’t: keep it as a draft")}</Button>
        <Button variant="tertiary" onClick={onClose}>
          {say("Later")}
        </Button>
      </div>
    </section>
  );
}

export function Composer({
  draft: first,
  accounts,
  helps = false,
  ask,
  answersIn,
  onClose,
  onChanged,
}: Props) {
  const [draft, setDraft] = useState(first);
  const [edit, setEditState] = useState<MailDraftEdit>(() => editOf(first));
  const [copies, setCopies] = useState(first.cc.length + first.bcc.length > 0);
  const [look, setLook] = useState<MailLookOver | null>(null);
  const [busy, setBusy] = useState<"look" | "send" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [helping, setHelping] = useState(false);

  // What the draft is to be, what PM has of it, and the one write at a time that brings the two together.
  const wanted = useRef(edit);
  const kept = useRef(JSON.stringify(edit));
  const writing = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);
  const done = useRef(false);
  const here = useRef(false);
  // What stands in a box and is no address, by its line.
  const left = useRef<Partial<Record<Line, string>>>({});
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const { id, kind } = first;
  const along = useDraftFiles(first, () => changed.current());
  const added = useRef(false);
  added.current = along.files.some((f) => f.own);

  /** Keep what is written now. Rejects when PM couldn't. */
  const keep = useCallback(() => {
    window.clearTimeout(timer.current);
    const next = writing.current
      .catch(() => {})
      .then(async () => {
        const now = JSON.stringify(wanted.current);
        if (done.current || now === kept.current) return;
        const saved = await saveMailDraft(id, wanted.current);
        kept.current = now;
        setDraft((d) => ({ ...d, came_from: saved.came_from, said: saved.said }));
      });
    writing.current = next;
    return next;
  }, [id]);

  const setEdit = (change: Partial<MailDraftEdit>) => {
    wanted.current = { ...wanted.current, ...change };
    setEditState(wanted.current);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      keep().then(
        () => setError(null),
        (e) => setError(String(e)),
      );
    }, SAVE_AFTER_MS);
  };

  // Closed in any way, by another mail or another tab: what was written stays, and nothing leaves nothing.
  const [firstEdit] = useState(edit);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      // A moment later, as React may only be putting the same page up again.
      window.setTimeout(() => {
        if (here.current || done.current) return;
        const leave =
          !added.current && isUntouched(kind, firstEdit, wanted.current)
            ? writing.current.catch(() => {}).then(() => discardMailDraft(id))
            : keep();
        void leave.catch(() => {}).then(() => changed.current());
      });
    };
  }, [id, kind, keep, firstEdit]);

  const account = accounts.find((a) => a.source_id === edit.source_id);
  const there = account ? MAIL_PROVIDER[account.provider] : say("your mailbox");

  const finish = (said?: string) => {
    done.current = true;
    onClose(said);
    onChanged();
  };

  async function toLook() {
    if (helping) return;
    const bad = Object.values(left.current)[0];
    if (bad !== undefined) {
      setError(say("“{bad}” isn’t an address. Change it or take it out.", { bad }));
      return;
    }
    setBusy("look");
    setError(null);
    try {
      await keep();
      if (!(await along.settled())) return;
      setLook(await lookAtMailDraft(id));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function send(seal: string) {
    setBusy("send");
    setError(null);
    let outcome: MailSendOutcome;
    try {
      outcome = await sendMailDraft(id, seal);
    } catch (e) {
      // It never left: it changed, or it is on its way already.
      setError(String(e));
      setLook(null);
      setBusy(null);
      onChanged();
      return;
    }
    setBusy(null);
    if (outcome === "sent") return finish(say("Sent."));
    if (outcome === "sent_without_copy")
      return finish(say("Sent. PM couldn’t put a copy of it in Sent."));
    setLook(null);
    if (outcome === "unsure") setDraft((d) => ({ ...d, state: "unsure" }));
    else {
      const why = (await mailDrafts().catch(() => [])).find((d) => d.id === id)?.said;
      setError(why ?? say("It wasn’t sent."));
    }
    onChanged();
  }

  // What became of one that was on its way when it was opened here.
  useEffect(() => {
    if (first.state !== "sending")
      setDraft((d) => ({ ...d, state: first.state, said: first.said }));
  }, [first.state, first.said]);

  if (draft.state === "unsure")
    return (
      <Unsure
        draft={draft}
        there={there}
        onClose={() => finish()}
        onDecide={(went) => {
          decideMailDraft(id, went).then(
            () => {
              if (went) return finish();
              setDraft((d) => ({ ...d, state: "draft", said: null }));
              onChanged();
            },
            (e) => setError(String(e)),
          );
        }}
      />
    );
  if (draft.state === "sending")
    return <p className="p-6 text-sm text-ink3">{say("This mail is on its way.")}</p>;
  if (look)
    return (
      <LookOver
        look={look}
        left={along.left}
        sending={busy === "send"}
        onSend={() => void send(look.seal)}
        onBack={() => setLook(null)}
      />
    );

  const taken = [...edit.to, ...edit.cc, ...edit.bcc];
  const line = (key: Line, label: string, autoFocus = false) => (
    <Recipients
      label={label}
      list={edit[key]}
      taken={taken}
      autoFocus={autoFocus}
      onChange={(list) => setEdit({ [key]: list })}
      onLeft={(text) => {
        if (text === null) delete left.current[key];
        else left.current[key] = text;
      }}
    />
  );
  const problem = error ?? draft.said;

  return (
    <section
      aria-label={KIND_WORDS[kind]}
      className="flex flex-col gap-2 p-6"
      data-help="mail-write"
      onKeyDown={(e) => {
        // Never sends: it goes to the last look, as the button does.
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && account?.can_send) {
          e.preventDefault();
          void toLook();
        }
      }}
    >
      <h2 className="font-head text-xl font-semibold text-ink">{KIND_WORDS[kind]}</h2>
      {problem !== null && <Callout as="p">{problem}</Callout>}
      <div className="flex items-center gap-2">
        <span className="w-10 shrink-0 text-xs text-ink3">{sayAs("who sent it", "From")}</span>
        <Input
          aria-label={say("Your name")}
          placeholder={say("Your name")}
          className="min-w-0 flex-1"
          value={edit.from_name}
          onChange={(e) => setEdit({ from_name: e.target.value })}
        />
        <Select
          aria-label={say("Send from")}
          className="min-w-0 flex-[1.5]"
          value={edit.source_id}
          onChange={(e) => setEdit({ source_id: e.target.value })}
        >
          {accounts.map((a) => (
            <option key={a.source_id} value={a.source_id}>
              {a.address}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {line("to", "To", kind === "new" || kind === "forward")}
        </div>
        {!copies && (
          <Button size="xs" variant="tertiary" className="mt-1" onClick={() => setCopies(true)}>
            {say("Cc, Bcc")}
          </Button>
        )}
      </div>
      {copies && line("cc", "Cc")}
      {copies && line("bcc", say("Bcc"))}
      {draft.came_from !== null && (
        <p className="pl-12 text-xs text-ink3">
          {say("The mail came from {cameFrom}, and asks for answers at the address above.", {
            cameFrom: draft.came_from,
          })}
        </p>
      )}
      <div className="flex items-center gap-2">
        <span className="w-10 shrink-0 text-xs text-ink3">{say("Subject")}</span>
        <Input
          aria-label={say("Subject")}
          className="min-w-0 flex-1"
          maxLength={500}
          value={edit.subject}
          onChange={(e) => setEdit({ subject: e.target.value })}
        />
      </div>
      <Textarea
        aria-label={say("Your text")}
        autoFocus={kind === "reply" || kind === "reply_all"}
        rows={9}
        className="mt-1 min-h-40 resize-y leading-relaxed"
        value={edit.text}
        readOnly={helping}
        aria-busy={helping || undefined}
        onChange={(e) => setEdit({ text: e.target.value })}
      />
      {helps && (
        <WriteHelp
          draftId={id}
          now={{ text: edit.text, subject: edit.subject }}
          reads={accounts.filter(
            (a) => a.source_id === edit.source_id || a.source_id === answersIn,
          )}
          ask={ask}
          keep={keep}
          onPut={setEdit}
          onWriting={setHelping}
        />
      )}
      {draft.quote !== null && edit.quoted && (
        <details className="text-xs text-ink3">
          <summary className="cursor-pointer">
            {draft.quote.forwarded
              ? say("The mail you forward")
              : say("With the mail you answer under it")}
          </summary>
          <div className="mt-2 max-h-60 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-border2 pl-3">
            {draft.quote.head}
            {"\n\n"}
            {draft.quote.text}
          </div>
          {!draft.quote.forwarded && (
            <Button
              size="xs"
              variant="tertiary"
              className="mt-1"
              onClick={() => setEdit({ quoted: false })}
            >
              {say("Leave it out")}
            </Button>
          )}
        </details>
      )}
      <DraftFiles along={along} />
      <div className="mt-1 flex flex-wrap items-start justify-between gap-2">
        {account && !account.can_send ? (
          <TurnOnSending key={account.source_id} account={account} />
        ) : (
          <Button
            variant="primary"
            disabled={busy !== null || helping}
            onClick={() => void toLook()}
          >
            {say("Check and send")}
          </Button>
        )}
        <div className="flex gap-2">
          <Button variant="tertiary" onClick={() => onClose()}>
            {say("Keep for later")}
          </Button>
          <Button
            variant="tertiary"
            onClick={() => {
              done.current = true;
              window.clearTimeout(timer.current);
              writing.current
                .catch(() => {})
                .then(() => discardMailDraft(id))
                .then(
                  () => finish(),
                  (e) => {
                    done.current = false;
                    setError(String(e));
                  },
                );
            }}
          >
            {say("Discard")}
          </Button>
        </div>
      </div>
    </section>
  );
}
