// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";

import { getSettings, setIndexingSpeed } from "../../lib/ipc";

type Speed = "fast" | "gentle";

export interface IndexingSpeed {
  /** "fast" (default) or "gentle" (paced for low-end machines). */
  speed: Speed;
  change: (next: Speed) => Promise<void>;
}

/** How hard PM works while it indexes, read once and written as it changes. */
export function useIndexingSpeed(onError: (message: string | null) => void): IndexingSpeed {
  const [speed, setSpeed] = useState<Speed>("fast");
  useEffect(() => {
    let here = true;
    getSettings()
      .then((s) => here && setSpeed(s?.indexing_speed === "gentle" ? "gentle" : "fast"))
      .catch((e) => here && onError(String(e)));
    return () => {
      here = false;
    };
  }, [onError]);
  const change = useCallback(
    async (next: Speed) => {
      onError(null);
      setSpeed(next); // optimistic, put back if the write fails
      try {
        await setIndexingSpeed(next);
      } catch (e) {
        setSpeed(next === "fast" ? "gentle" : "fast");
        onError(String(e));
      }
    },
    [onError],
  );
  return { speed, change };
}
