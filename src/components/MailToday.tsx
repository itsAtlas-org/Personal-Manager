// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mail under today's plan (#1709): how much is new, how much waits, and the two or three that have waited
// longest for the person. Which those are is the engine's to say (`assistant/mail_today.rs`), with no model, so
// the phone can show the same. One the plan names already isn't said twice.
//
// A number opens its list in the Mail tab and a row opens the mail. The × is the Mail tab's "Not waiting".

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatDate } from "../lib/format";
import { mailToday, onBriefingUpdated, onMailChanged, settleMailToday } from "../lib/ipc";
import { partyName, subjectWords } from "../lib/mail";
import { runMutation } from "../lib/runMutation";
import { mailHref, mailListHref, onTargetClick, OPENS } from "../lib/targets";
import type { MailToday as Today } from "../lib/types";
import { UndoStrip, useUndoNotices } from "./people/UndoStrip";
import { Callout, IconButton } from "./ui";
import { say, sayCount } from "../kit/lib/words";

/** What the engine says, kept up to date. A pass over the mailbox tells of many changes, so while one answer
 *  is on its way only one more is asked for. */
function useMailToday(): { today: Today | null; reload: () => Promise<void> } {
  const [today, setToday] = useState<Today | null>(null);
  const asking = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const here = useRef(true);
  const reload = useCallback((): Promise<void> => {
    again.current = true;
    asking.current ??= (async () => {
      try {
        while (again.current && here.current) {
          again.current = false;
          const now = await mailToday();
          if (here.current) setToday(now);
        }
      } catch {
        // No mail, or none for this window: the plan stands without it.
        if (here.current) setToday(null);
      } finally {
        asking.current = null;
      }
    })();
    return asking.current;
  }, []);
  useEffect(() => {
    here.current = true;
    void reload();
    const heard = [onMailChanged, onBriefingUpdated].map((on) => on(() => void reload()));
    return () => {
      here.current = false;
      for (const one of heard) void one.then((stop) => stop()).catch(() => {});
    };
  }, [reload]);
  return { today, reload };
}

export function MailToday({ named }: { named: ReadonlySet<string> }) {
  const { today, reload } = useMailToday();
  // Gone from the page at the press; the engine's answer comes back without it a moment later.
  const [away, setAway] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const undo = useUndoNotices();

  const settle = async (id: number, waiting: boolean) => {
    const done = await runMutation(() => settleMailToday(id, waiting), setError);
    if (done) await reload();
    return done;
  };
  const notWaiting = async (id: number) => {
    setAway((was) => new Set(was).add(id));
    const back = () => setAway((was) => new Set([...was].filter((a) => a !== id)));
    if (!(await settle(id, false))) return back();
    undo.push(
      say("Off the list until a newer mail comes."),
      async () => {
        if (await settle(id, true)) back();
      },
      undefined,
      "mail-today",
    );
  };

  const counts = today && [
    { list: "new", n: today.new, words: sayCount(today.new, "{n} new", "{n} new") },
    {
      list: "you",
      n: today.you,
      words: sayCount(today.you, "{n} waiting on you", "{n} waiting on you"),
    },
    {
      list: "others",
      n: today.others,
      words: sayCount(today.others, "{n} waiting on others", "{n} waiting on others"),
    },
  ];
  const some = counts?.filter((c) => c.n > 0) ?? [];
  const rows = today?.longest.filter((m) => !away.has(m.id) && !named.has(mailHref(m.id))) ?? [];
  // The notices outlive the last row, so the Undo of it can still be pressed.
  return (
    <>
      {some.length > 0 && (
        <div
          className="pm-day-plan text-sm text-ink2"
          data-help="mail-today"
          onClick={onTargetClick}
        >
          <div className="pm-day-part flex flex-wrap items-baseline gap-x-2">
            <h3>{say("Mail")}</h3>
            <p className="font-normal">
              {some.map(({ list, words }, i) => (
                <span key={list}>
                  {i > 0 && " · "}
                  <a href={mailListHref(list as "new")} className="hover:underline">
                    {words}
                  </a>
                </span>
              ))}
            </p>
          </div>
          {rows.length > 0 && (
            <ul aria-label={say("Waiting on you the longest")}>
              {rows.map((mail) => {
                const href = mailHref(mail.id);
                const [who, subject] = [partyName(mail.from), subjectWords(mail.subject.trim())];
                return (
                  <li key={mail.id} className="pm-plan-row" {...{ [OPENS]: href }}>
                    <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <span className="pm-plan-text">
                        <a href={href} className="hover:underline">
                          {say("{who}: {subject}", { who, subject })}
                        </a>
                      </span>
                      <span className="pm-plan-why">
                        {say("Waiting since {day}", { day: formatDate(mail.since) })}
                      </span>
                    </div>
                    <IconButton
                      variant="subtle"
                      label={say("Not waiting: {subject}", { subject })}
                      title={say("Not waiting: off the list until a newer mail comes")}
                      className="pm-plan-end"
                      onClick={() => void notWaiting(mail.id)}
                    >
                      <span aria-hidden>✕</span>
                    </IconButton>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {error && <Callout className="mt-2">{error}</Callout>}
      {undo.notices.length > 0 &&
        // At the foot of the window: a look's glass would hold it inside this panel.
        createPortal(
          <UndoStrip notices={undo.notices} onUndo={undo.undo} onDismiss={undo.dismiss} />,
          document.body,
        )}
    </>
  );
}
