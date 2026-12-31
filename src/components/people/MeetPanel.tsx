// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Who did you meet?" on the Focus tab (spec 6.3, #1224): the newest meeting that is owed an answer,
// with its guests who accepted already ticked, so answering is one press on Save. It replaces the
// app-wide strip. It reads nothing itself: the meetings are the App's one list (the People badge and
// People's own list read it too), and every answer goes out through the cards' own ipc.
//
// Not now hides the panel until tomorrow (the user's civil day) or until a meeting is owed that
// wasn't when it was said; it is remembered on this device only, under the strip's old key, so a
// "Not now" said before this change still holds.
//
// An answered card leaves at once (the App's list is re-read right after through `onAnswered`, and
// again on `people://changed`). When the last one goes the panel says so, politely, and stays until
// the user leaves the tab: there is no timer. The panel is a named region ("Who did you meet?") that
// holds focus once the card that had it is gone, so neither Save nor Not now drops the keyboard on
// the page; its status line stays in the tree from the first render, which is what makes a screen
// reader read the text put in it afterwards.
//
// Skip all skips what is on screen, never a meeting folded behind "Show {n} more meetings": a skip
// is a stored answer the user must have seen the question for.
//
// Depth only reveals: Glance shows the newest meeting alone, with no reply words, count or Skip
// all, and no address under a known guest; Standard and up show the rest. A guest PM doesn't know is
// named by what the invite carries (name and address), at every depth, since the address is all there
// is to tell them apart by.

import { useEffect, useId, useRef, useState } from "react";
import {
  civilToday,
  dismissFor,
  meetingKey,
  questionVisible,
  readDismissal,
  writeDismissal,
  type Dismissal,
} from "../../lib/meetings";
import { skipOwedMeetings } from "../../lib/skipMeetings";
import type { OwedMeeting } from "../../lib/types";
import { useDepth } from "../../theme";
import { Button, Callout, Card } from "../ui";
import { MeetCard } from "./MeetCard";
import { say, sayCount } from "../../kit/lib/words";

/** How many meetings show before "Show {n} more meetings". */
export const PANEL_CARDS = 3;

interface Props {
  /** The meetings owed an answer, newest first. */
  owed: readonly OwedMeeting[];
  /** The user's IANA zone, so "tomorrow" is theirs; the device's own day when it isn't known. */
  zone?: string | null;
  /** Something was answered: the owner re-reads what is owed. */
  onAnswered?: () => void;
  onOpenPerson?: (uid: string) => void;
}

export function MeetPanel({ owed, zone, onAnswered, onOpenPerson }: Props) {
  const { minimal, showMeta } = useDepth();
  const headingId = useId();
  const [dismissal, setDismissal] = useState<Dismissal | null>(readDismissal);
  // Not now was pressed here: the panel is gone, and focus goes to a hidden note in its place.
  const [dismissedHere, setDismissedHere] = useState(false);
  // Meetings answered here, so a card goes before the App's list has been re-read.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [answeredAny, setAnsweredAny] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [inFlight, setInFlight] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const home = useRef<HTMLElement>(null);

  const left = owed.filter((m) => !gone.has(meetingKey(m)));
  const today = civilToday(zone, new Date());
  const allDone = left.length === 0;
  const visible = allDone ? answeredAny : questionVisible(left, dismissal, today);
  const parked = dismissedHere && !visible;
  useEffect(() => {
    if (parked) home.current?.focus();
  }, [parked]);

  const room = minimal ? 1 : expanded ? left.length : PANEL_CARDS;
  const shown = left.slice(0, room);
  const hidden = left.length - shown.length;
  const many = left.length > 1;
  const busy = skipping || inFlight > 0;

  function answered(done: readonly OwedMeeting[]) {
    setGone((prev) => new Set([...prev, ...done.map(meetingKey)]));
    setAnsweredAny(true);
    onAnswered?.();
    // The card that held focus is gone: keep it on the panel.
    home.current?.focus();
  }

  /** Skip the meetings on screen: all of them while none is folded away. */
  async function skipShown() {
    setSkipping(true);
    setProblem(null);
    const { skipped, problem: failed } = await skipOwedMeetings(shown);
    setProblem(failed);
    setSkipping(false);
    if (skipped.size > 0) answered(shown.filter((m) => skipped.has(meetingKey(m))));
  }

  if (!visible) {
    // Not now: nothing to see, but focus has somewhere to go that a screen reader names.
    return parked ? (
      <section ref={home} tabIndex={-1} role="status" className="sr-only">
        {say("Hidden for now.")}
      </section>
    ) : null;
  }

  return (
    <section
      ref={home}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="mb-5"
      data-help="people-meet"
    >
      <Card className="px-4 py-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 id={headingId} className="text-xs font-semibold text-ink3">
            {say("Who did you meet?")}
            {many && showMeta && (
              <span className="ml-2 font-normal normal-case tracking-normal text-ink3">
                {say("{n} meetings", { n: left.length })}
              </span>
            )}
          </h2>
          {!allDone && (
            <Button
              variant="tertiary"
              size="sm"
              disabled={busy}
              onClick={() => {
                const next = dismissFor(left, today);
                writeDismissal(next);
                setDismissal(next);
                setDismissedHere(true);
              }}
            >
              {say("Not now")}
            </Button>
          )}
        </div>
        {problem && (
          <Callout tone="danger" size="sm" className="mb-2">
            {problem}
          </Callout>
        )}
        {/* In the tree from the first render, so what is put in it is announced. */}
        <p role="status" className={allDone ? "mt-2 text-sm text-ink2" : "sr-only"}>
          {allDone ? say("All answered.") : ""}
        </p>
        <div className="flex flex-col gap-4">
          {shown.map((m, i) => (
            <div key={meetingKey(m)} className={i > 0 ? "border-t border-border pt-4" : ""}>
              <MeetCard
                meeting={m}
                bare
                locked={skipping}
                onAnswered={(done) => answered([done])}
                onBusy={(on) => setInFlight((n) => n + (on ? 1 : -1))}
                onOpenPerson={onOpenPerson}
              />
            </div>
          ))}
        </div>
        {((hidden > 0 && !minimal) || (many && showMeta)) && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {hidden > 0 && !minimal && (
              <Button
                variant="tertiary"
                size="sm"
                disabled={busy}
                onClick={() => setExpanded(true)}
              >
                {sayCount(hidden, "Show {n} more meeting", "Show {n} more meetings")}
              </Button>
            )}
            {many && showMeta && (
              <Button variant="tertiary" size="sm" disabled={busy} onClick={() => void skipShown()}>
                {hidden > 0 ? say("Skip these {n}", { n: shown.length }) : say("Skip all")}
              </Button>
            )}
          </div>
        )}
      </Card>
    </section>
  );
}
