// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A window that asks a model: how far it is, and a way to stop it. It stops by itself when the window closes.

import { useEffect, useRef, useState } from "react";
import type { Asking } from "../asking/ask";
import type { PmError } from "../lib/pm";
import { asPmError } from "./OnlineChoice";

export interface Progress {
  done: number;
  all: number;
}

export function useAsking() {
  const [online, setOnline] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<PmError | null>(null);
  const stopper = useRef<AbortController | null>(null);
  useEffect(() => () => stopper.current?.abort(), []);

  /** Ask, and give `then` what came of it, unless the window is gone by then. */
  const run = async <T>(
    work: (asking: Asking) => Promise<T>,
    then: (got: T) => void,
  ): Promise<void> => {
    const mine = new AbortController();
    stopper.current = mine;
    setError(null);
    setProgress({ done: 0, all: 0 });
    const isGone = () => stopper.current !== mine;
    try {
      const got = await work({
        online,
        signal: mine.signal,
        onProgress: (done, all) => {
          if (!isGone()) setProgress({ done, all });
        },
      });
      if (!isGone()) then(got);
    } catch (failed) {
      if (!isGone()) setError(asPmError(failed));
    } finally {
      if (!isGone()) setProgress(null);
    }
  };
  return {
    online,
    setOnline,
    progress,
    error,
    setError,
    run,
    stop: () => stopper.current?.abort(),
  };
}
