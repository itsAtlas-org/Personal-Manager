// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "This is me" (#1307): the quiet line People shows while nobody is marked as the user, and the
// picker it opens. The picker starts on the contact holding a linked account's email when exactly
// one does (the backend says who). "Don't ask again" dismisses the line for good; the person's own
// ⋯ menu still offers it.

import { useEffect, useRef, useState } from "react";
import { dismissPeopleMePrompt, peopleMePrompt } from "../../lib/ipc";
import type { MePrompt } from "../../lib/types";
import { Button, Dialog } from "../ui";
import { PersonPicker } from "./PersonPicker";
import { say } from "../../kit/lib/words";

const NOBODY_LEFT_OUT: ReadonlySet<number> = new Set();

interface Props {
  /** Moves whenever people change, so the line reads again. */
  version: number;
  /** Mark this person as the user. */
  onChoose: (id: number) => void;
  /** Run a write, with the tab's own words for a failure. */
  run: (write: () => Promise<unknown>) => void;
  /** The line was answered and has gone, with whatever had focus: put focus somewhere. */
  onGone: () => void;
}

export function ThisIsMe({ version, onChoose, run, onGone }: Props) {
  const [prompt, setPrompt] = useState<MePrompt | null>(null);
  const [picking, setPicking] = useState(false);
  const sent = useRef(0);
  const answered = useRef(false);
  const offered = !!prompt?.offer;

  // An answer takes the line away only once the store has said so, and takes the focused button
  // (or the one the picker handed focus back to) with it.
  useEffect(() => {
    if (offered || !answered.current) return;
    answered.current = false;
    if (document.activeElement === document.body) onGone();
  }, [offered, onGone]);

  useEffect(() => {
    const n = ++sent.current;
    peopleMePrompt()
      .then((p) => {
        if (n === sent.current) setPrompt(p);
      })
      // A line that can't be read is just not offered.
      .catch(() => {});
  }, [version]);

  if (!prompt?.offer) return null;
  const suggested = prompt.suggested;
  const choose = (id: number) => {
    answered.current = true;
    setPicking(false);
    onChoose(id);
  };

  return (
    <div
      data-help="people-me"
      className="flex flex-wrap items-center gap-x-2 border-b border-border px-4 py-2 text-xs text-ink3"
    >
      <span>{say("Are you in this list?")}</span>
      <Button variant="tertiary" size="xs" onClick={() => setPicking(true)}>
        {say("Choose yourself")}
      </Button>
      <Button
        variant="tertiary"
        size="xs"
        onClick={() => {
          answered.current = true;
          run(dismissPeopleMePrompt);
        }}
      >
        {say("Don’t ask again")}
      </Button>
      {picking && (
        <Dialog
          open
          onClose={() => setPicking(false)}
          title={say("Which one is you?")}
          subtitle={say(
            "PM stops counting you among the people you meet. Google and Apple aren't told.",
          )}
          helpId="people-me"
          footer={
            <Button variant="tertiary" onClick={() => setPicking(false)}>
              {say("Cancel")}
            </Button>
          }
        >
          <div className="mt-4 flex flex-col gap-3">
            {suggested && (
              <div className="flex items-center justify-between gap-3">
                <span className="min-w-0 break-words text-sm text-ink">{suggested.name}</span>
                <Button variant="secondary" size="xs" onClick={() => choose(suggested.id)}>
                  {say("This is me")}
                </Button>
              </div>
            )}
            <PersonPicker
              exclude={NOBODY_LEFT_OUT}
              onPick={(p) => choose(p.id)}
              label={say("Search for yourself")}
            />
          </div>
        </Dialog>
      )}
    </div>
  );
}
