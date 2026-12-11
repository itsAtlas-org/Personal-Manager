// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Skip all" on "Who did you meet?": one answer per meeting, shared by the dialog (People, the
// Calendar) and the Focus panel so the two skip the same way. It stops at the first meeting that
// fails; the ones skipped before it stay skipped.

import { answerMeeting } from "./ipc";
import { forgetDraft } from "./meetingDrafts";
import { meetingKey } from "./meetings";
import { errorWords } from "./people";
import type { OwedMeeting } from "./types";

export interface SkipResult {
  /** The `meetingKey`s of every meeting skipped. */
  skipped: Set<string>;
  /** Why it stopped early, in words for the user; null when every meeting went. */
  problem: string | null;
}

/** Skip every meeting in `list` that can be skipped. One with no iCal id can only be logged, so it
 *  stays. A skipped meeting's unsaved ticks and note go with it. */
export async function skipOwedMeetings(list: readonly OwedMeeting[]): Promise<SkipResult> {
  const skipped = new Set<string>();
  try {
    for (const m of list) {
      if (m.uid === "") continue;
      await answerMeeting(m.uid, m.start, [], "skipped", null, m.title);
      skipped.add(meetingKey(m));
      forgetDraft(m);
    }
    return { skipped, problem: null };
  } catch (err) {
    return { skipped, problem: errorWords(err) };
  }
}
