// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How the open mail looks, asked of the mailbox when it is opened, and its pictures from the web: none of
// them is fetched before the person pressed for it, for this mail or once for its sender.

import { useCallback, useEffect, useRef, useState } from "react";
import { mailPage, mailWebPicture, showPicturesFrom } from "../../lib/ipc";
import { inTurn } from "../../lib/mailPage";
import type { MailLook } from "../../lib/types";

/** How many pictures are fetched at once. */
const AT_ONCE = 6;

/** `wanted` is false while the person reads the words only: then nothing is asked for. */
export function useMailPage(id: number, wanted: boolean) {
  // `null`: it is only words. `undefined`: not known yet.
  const [look, setLook] = useState<MailLook | null | undefined>(undefined);
  const [failed, setFailed] = useState<string | null>(null);
  const [got, setGot] = useState<Record<string, string>>({});
  const [fetching, setFetching] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [tries, setTries] = useState(0);
  // What still runs for a mail that is no longer open stops at its next step.
  const turn = useRef(0);

  const fetchPictures = useCallback(
    async (numbers: readonly number[]) => {
      const mine = turn.current;
      const over = () => turn.current !== mine;
      setPressed(true);
      setFetching(true);
      await inTurn(
        numbers,
        AT_ONCE,
        async (n) => {
          // One that doesn't come stays an empty frame, with its own words in it.
          const at = await mailWebPicture(id, n).catch(() => null);
          if (at && !over()) setGot((all) => ({ ...all, [n]: at }));
        },
        over,
      );
      if (!over()) setFetching(false);
    },
    [id],
  );

  useEffect(() => {
    const latest = turn;
    const mine = ++latest.current;
    setLook(undefined);
    setFailed(null);
    setGot({});
    setPressed(false);
    setFetching(false);
    if (wanted) {
      mailPage(id).then(
        (found) => {
          if (turn.current !== mine) return;
          setLook(found);
          if (found?.web_pictures === "always") void fetchPictures(found.on_the_web);
        },
        (e) => {
          if (turn.current === mine) setFailed(String(e));
        },
      );
    }
    return () => {
      latest.current++;
    };
  }, [id, wanted, tries, fetchPictures]);

  /** Whether this sender's pictures always show from now on. */
  const setAlways = useCallback(
    async (always: boolean) => {
      const mine = turn.current;
      await showPicturesFrom(id, always);
      if (turn.current === mine) {
        setLook((l) => l && { ...l, web_pictures: always ? "always" : "ask" });
      }
    },
    [id],
  );

  return {
    look,
    failed,
    pictures: look ? { ...look.pictures, ...got } : got,
    fetching,
    pressed,
    showPictures: () => fetchPictures(look?.on_the_web ?? []),
    setAlways,
    retry: () => setTries((n) => n + 1),
  };
}
