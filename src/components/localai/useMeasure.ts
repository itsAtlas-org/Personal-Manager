// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";

import { activeLocalMeasure, cancelLocalMeasure, measureLocalSpeed } from "../../lib/ipc";
import type { LocalMeasure } from "../../lib/types";

/** The speed measurement as the tab holds it — what `useMeasure` hands down. */
export interface Measure {
  /** The one running, or how the last one ended while that is still news. */
  job: LocalMeasure | null;
  /** Start was pressed and the job isn't on screen yet, nor refused. */
  starting: boolean;
  /** Why the last Start was refused. */
  error: string | null;
  /** The refusal is no longer about what the view shows. */
  clearError: () => void;
  start: (model: string) => Promise<void>;
  cancel: () => void;
}

/** The ending a view has shown and then left, by when its measurement started. The backend keeps a
 *  finished job until the next one, so without this every visit to the tab would say "Cancelled."
 *  again. */
let left: number | null = null;

/**
 * "Measure speed", held by the tab: while one runs, the role tests above are blocked too.
 *
 * The job is the backend's and takes minutes, so it outlives this view: it is read on mount, and
 * each second only while something runs. A stored result is not here — it rides the recommendations
 * — so `onLanded` says when to read them again.
 *
 * A new `endpointEpoch` drops how the last one ended, which was about the old server. A running one
 * stays: Rust stops it, and it says so itself.
 */
export function useMeasure(endpointEpoch: number, onLanded: () => void): Measure {
  const [job, setJob] = useState<LocalMeasure | null>(null);
  const [starting, setStarting] = useState(false);
  /** The backend has taken the job on and no read has shown it yet. */
  const [begun, setBegun] = useState(false);
  const awaited = useRef(false);
  const [error, setError] = useState<string | null>(null);

  // While rendering, so no frame shows the old server's ending under the new one's address.
  const [epoch, setEpoch] = useState(endpointEpoch);
  if (epoch !== endpointEpoch) {
    setEpoch(endpointEpoch);
    setError(null);
    setStarting(false);
    setBegun(false);
    if (job && !job.running) setJob(null);
  }
  const epochNow = useRef(endpointEpoch);
  useEffect(() => {
    epochNow.current = endpointEpoch;
  }, [endpointEpoch]);

  // Reads can answer out of order, and only the newest one counts.
  const issued = useRef(0);
  const applied = useRef(0);
  const read = useCallback(() => {
    const n = ++issued.current;
    activeLocalMeasure()
      .then((snap) => {
        if (n <= applied.current) return;
        applied.current = n;
        setJob(snap && !snap.running && snap.started_at_ms === left ? null : snap);
        if (awaited.current) {
          awaited.current = false;
          setBegun(false);
          setStarting(false);
        }
      })
      .catch(() => {
        /* a failed read leaves the view as it is; the next tick corrects it */
      });
  }, []);

  const watching = begun || !!job?.running;
  useEffect(() => {
    read();
    if (!watching) return;
    const id = setInterval(read, 1000);
    return () => clearInterval(id);
  }, [watching, endpointEpoch, read]);

  // Said once per result, to whichever callback is current.
  const landed = useRef(onLanded);
  useEffect(() => {
    landed.current = onLanded;
  });
  const done = job && !job.running && job.ending === "done" ? job.started_at_ms : null;
  useEffect(() => {
    if (done !== null) landed.current();
  }, [done]);

  const ended = useRef<number | null>(null);
  useEffect(() => {
    ended.current = job && !job.running ? job.started_at_ms : null;
  }, [job]);
  useEffect(
    () => () => {
      if (ended.current !== null) left = ended.current;
    },
    [],
  );

  const start = useCallback(
    async (model: string) => {
      const asked = epochNow.current;
      setStarting(true);
      setError(null);
      setJob(null);
      // A read already in the air would put the last ending back.
      applied.current = issued.current;
      try {
        await measureLocalSpeed(model);
        awaited.current = true;
        setBegun(true);
      } catch (e) {
        if (epochNow.current !== asked) return;
        setStarting(false);
        setError(String(e));
        // The refused claim cleared whatever the backend held; a read says what it holds now.
        read();
      }
    },
    [read],
  );

  const cancel = useCallback(() => {
    void cancelLocalMeasure()
      .catch(() => false)
      .then(read);
  }, [read]);

  const clearError = useCallback(() => setError(null), []);

  return { job, starting, error, clearError, start, cancel };
}
