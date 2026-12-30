// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who PM offers for the meeting being made (`expectedGuests`), asked again as its title, its guests and
// the people on it change. The caller passes how to ask, as the guest box's lookup in People is passed.

import { useEffect, useMemo, useRef, useState } from "react";
import { addressKey, offeredGuests, type GuestSuggestion } from "../../../lib/calendarEdit/guests";
import type { ExpectedGuest, MeetingToFill } from "../../../lib/types";

export type AskExpected = (meeting: MeetingToFill) => Promise<ExpectedGuest[]>;

/** How long the title rests before PM is asked again. */
const DELAY_MS = 250;
const NOBODY: readonly ExpectedGuest[] = [];

/** Whoever is offered now, the likeliest first, less those on the list by now and `never` (the account
 *  saving the event, its organiser). The same array until that changes. Asked only while `wanted` (the guest box was opened, or
 *  the event has a Google Meet); the last answer stays until the next one is there. */
export function useExpectedGuests(
  ask: AskExpected | undefined,
  wanted: boolean,
  meeting: {
    title: string;
    guests: readonly { email: string }[];
    people: readonly { id: number }[];
  },
  never: { me: string | null; organizer: string | null },
): readonly GuestSuggestion[] {
  const [offered, setOffered] = useState<readonly ExpectedGuest[]>(NOBODY);
  const asked = useRef(0);
  const first = useRef(true);
  const askRef = useRef(ask);
  useEffect(() => {
    askRef.current = ask;
  });
  const query = JSON.stringify({
    title: meeting.title.trim(),
    guests: meeting.guests.map((g) => addressKey(g.email)),
    people: meeting.people.map((p) => p.id),
  } satisfies MeetingToFill);
  useEffect(() => {
    const n = ++asked.current;
    if (!wanted || !askRef.current) return;
    // The first answer is waited for with the box open, so it is asked for at once.
    const timer = setTimeout(
      () => {
        first.current = false;
        askRef
          .current?.(JSON.parse(query) as MeetingToFill)
          .then((rows) => {
            if (n === asked.current) setOffered(rows);
          })
          // Nobody is offered: the box still finds whoever is typed.
          .catch(() => {
            if (n === asked.current) setOffered(NOBODY);
          });
      },
      first.current ? 0 : DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [query, wanted]);
  const { me, organizer } = never;
  return useMemo(() => {
    const present = (JSON.parse(query) as MeetingToFill).guests;
    return offeredGuests(offered, present, [me, organizer]);
  }, [offered, query, me, organizer]);
}
