// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The meetings PM has written down, for the list on the Meetings page.

import { useCallback, useEffect, useState } from "react";

import { useDocumentWrites } from "./documentWrites";
import { onVoiceInputChanged, recordedMeetings } from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";
import type { Meeting, RecordedMeeting } from "./types";

/** `list` is null until PM has said. It is read again when `meeting`, the one PM records, is a document. */
export function useRecordedMeetings(meeting: Meeting | null) {
  const [list, setList] = useState<RecordedMeeting[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    recordedMeetings()
      .then((now) => {
        setList(now);
        setError(null);
      })
      .catch((e: unknown) => setError(String(e)));
  }, []);
  const done = meeting?.stage === "done" ? meeting.document : null;
  useEffect(load, [load, done]);
  // Another vault may be open.
  useEffect(() => subscribeUntilCleanup(() => onVoiceInputChanged(load)), [load]);
  // A new title, or the speakers' names.
  useDocumentWrites((document) =>
    setList(
      (was) => was && was.map((m) => (m.document.id === document.id ? { ...m, document } : m)),
    ),
  );
  return { list, error, load };
}
