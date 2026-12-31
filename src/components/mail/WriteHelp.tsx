// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Under a mail being written: say what it should say, and the assistant writes it (#1498). Its words go into
// the text above, where the person reads and changes them, with Undo. It says what it looked at, and which
// dates, times and numbers nobody gave it. It never sends, and never says who gets the mail.

import { useCallback, useEffect, useRef, useState } from "react";
import { helpWriteMail, stopMailWriting } from "../../lib/ipc";
import { seenWords, stillUnsaid, usedWords } from "../../lib/mailWriting";
import type { MailAccount, MailWritten } from "../../lib/types";
import { Button, Callout, Input } from "../ui";
import { AssistantLeave } from "./AssistantLeave";
import { say } from "../../kit/lib/words";

/** What the assistant can change of a mail. */
interface Words {
  text: string;
  subject: string;
}

interface Props {
  draftId: number;
  now: Words;
  /** The accounts it would read for this mail: the one it answers in and the one it goes from. */
  reads: readonly MailAccount[];
  /** What the person asked for already, in the Focus box. */
  ask?: string;
  /** Keep the draft as it is now, since Rust reads it there. */
  keep: () => Promise<unknown>;
  onPut: (words: Words) => void;
  /** It is writing: the text above waits. */
  onWriting: (on: boolean) => void;
}

export function WriteHelp({ draftId, now, reads, ask, keep, onPut, onWriting }: Props) {
  const [typed, setTyped] = useState(ask ?? "");
  const [running, setRunning] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [wrote, setWrote] = useState<{ written: MailWritten; before: Words } | null>(null);
  // As they are when the answer comes, not when it was asked for.
  const live = useRef({ now, keep, onPut, onWriting });
  live.current = { now, keep, onPut, onWriting };
  const here = useRef(false);
  const busy = useRef(false);

  const write = useCallback(
    async (words: string) => {
      if (words.trim() === "" || busy.current) return;
      busy.current = true;
      setRunning(true);
      setSaid(null);
      live.current.onWriting(true);
      try {
        await live.current.keep();
        const written = await helpWriteMail(draftId, words);
        if (!here.current) return;
        if (written === null) return setSaid(say("Stopped."));
        const before = live.current.now;
        live.current.onPut({ text: written.text, subject: written.subject ?? before.subject });
        setWrote({ written, before });
        setTyped("");
      } catch (e) {
        if (here.current) setSaid(String(e));
      } finally {
        busy.current = false;
        if (here.current) {
          setRunning(false);
          live.current.onWriting(false);
        }
      }
    },
    [draftId],
  );

  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      // Closed on the way: nobody would read the answer.
      if (busy.current) void stopMailWriting().catch(() => {});
    };
  }, []);

  const unread = reads.find((a) => a.assistant !== true);
  const may = unread === undefined;
  // Asked for in the Focus box: it is written once the assistant may read what it needs.
  const waits = useRef(ask);
  useEffect(() => {
    if (!may || waits.current === undefined) return;
    const timer = window.setTimeout(() => {
      const words = waits.current;
      waits.current = undefined;
      if (words !== undefined) void write(words);
    });
    return () => window.clearTimeout(timer);
  }, [may, write]);

  if (unread) {
    // They said no: Settings has it, and nothing nags here.
    if (unread.assistant === false && ask === undefined) return null;
    return <AssistantLeave key={unread.source_id} account={unread} />;
  }

  const untouched = wrote !== null && now.text === wrote.written.text;
  const check = wrote ? stillUnsaid(wrote.written, now.text) : [];
  return (
    <div className="flex flex-col gap-2" data-help="mail-help-write">
      <div className="flex items-center gap-2">
        <Input
          aria-label={say("Tell the assistant what to write")}
          placeholder={
            now.text.trim() === ""
              ? say("Tell the assistant what to write: Thursday works")
              : say("Tell the assistant what to change: shorter, in French")
          }
          className="min-w-0 flex-1"
          maxLength={1000}
          value={typed}
          readOnly={running}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void write(typed);
          }}
        />
        {running ? (
          <Button onClick={() => void stopMailWriting().catch(() => {})}>{say("Stop")}</Button>
        ) : (
          <Button disabled={typed.trim() === ""} onClick={() => void write(typed)}>
            {now.text.trim() === "" ? say("Write") : say("Change")}
          </Button>
        )}
      </div>
      <p role="status" className="text-xs text-ink3 empty:hidden">
        {running
          ? say("The assistant is writing…")
          : (said ?? (untouched ? say("Read it before you send it.") : ""))}
      </p>
      {wrote && !running && now.text.trim() !== "" && (
        <>
          {wrote.written.missing !== null && (
            <Callout as="p">
              {say("Still missing: {missing}", { missing: wrote.written.missing })}
            </Callout>
          )}
          {check.length > 0 && (
            <Callout>
              <p>{say("Nobody told the assistant this, so check it:")}</p>
              <ul className="m-0 list-disc pl-5">
                {check.map((words) => (
                  <li key={words}>{words}</li>
                ))}
              </ul>
            </Callout>
          )}
          <div className="flex items-start justify-between gap-3">
            <ul
              aria-label={say("What PM looked at")}
              className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0 text-xs text-ink3"
            >
              {wrote.written.told.map((one, at) => {
                const { what, says } = usedWords(one);
                return (
                  <li key={at} className="break-words">
                    <span className="font-semibold text-ink2">{what}</span>
                    {says !== "" && `: ${says}`} ({seenWords(one)})
                  </li>
                );
              })}
            </ul>
            {untouched && (
              <Button
                size="xs"
                variant="tertiary"
                onClick={() => {
                  onPut(wrote.before);
                  setWrote(null);
                }}
              >
                {say("Undo")}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
