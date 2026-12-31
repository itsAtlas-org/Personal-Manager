// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pill that floats above the other windows while PM records a meeting (`pill.rs`), as the user chose it
// on this computer. Rust keeps the choice and tells every window: it can be changed in the pill too.

import { useCallback, useEffect, useState } from "react";

import { meetingPill, onMeetingPill, setMeetingPill } from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";
import type { MeetingPill } from "./types";

export interface PillChoice {
  /** Null until PM has said. */
  pill: MeetingPill | null;
  choose: (choice: { on?: boolean; words?: boolean }) => void;
  /** Why the last choice wasn't kept. */
  error: string | null;
}

export function useMeetingPill(): PillChoice {
  const [pill, setPill] = useState<MeetingPill | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let left = false;
    const off = subscribeUntilCleanup(() => onMeetingPill(setPill));
    meetingPill()
      .then((now) => !left && setPill(now))
      .catch(() => {});
    return () => {
      left = true;
      off();
    };
  }, []);

  const choose = useCallback<PillChoice["choose"]>(
    (choice) => {
      if (!pill) return;
      const { on, words } = { ...pill, ...choice };
      setError(null);
      // At once: the window itself takes a moment.
      setPill({ ...pill, on, words });
      setMeetingPill(on, words).catch((e: unknown) => {
        setPill(pill);
        setError(String(e));
      });
    },
    [pill],
  );
  return { pill, choose, error };
}
