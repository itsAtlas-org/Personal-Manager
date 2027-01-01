// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Some words in PM's voice, to hear what was chosen in Settings → Voice.

import { useCallback, useEffect, useRef, useState } from "react";

import { appLanguage } from "../../kit/lib/words";
import { endSpeaking, hushSpeaking, speakSentence, startSpeaking } from "../ipc";

export interface Sample {
  /** Its voice is being got ready, or is heard. */
  state: "quiet" | "coming" | "heard";
  /** Why it wasn't. */
  why: string | null;
  play: (words: string) => void;
  stop: () => void;
}

export function useSample(): Sample {
  const [state, setState] = useState<Sample["state"]>("quiet");
  const [why, setWhy] = useState<string | null>(null);
  /** Counts up with each one, and when it is stopped: what comes of an earlier one is for nobody. */
  const round = useRef(0);
  const open = useRef<number | null>(null);

  const stop = useCallback(() => {
    round.current += 1;
    if (open.current !== null) void hushSpeaking(open.current).catch(() => {});
    open.current = null;
    setState("quiet");
  }, []);
  // Nobody hears it out on another page.
  useEffect(() => stop, [stop]);

  const play = useCallback(
    (words: string) => {
      stop();
      const mine = round.current;
      const over = (trouble: string | null) => {
        if (round.current !== mine) return;
        open.current = null;
        setState("quiet");
        setWhy(trouble);
      };
      setWhy(null);
      setState("coming");
      void (async () => {
        const { id } = await startSpeaking(appLanguage().slice(0, 2), (event) => {
          if (event.kind === "over") over(event.why);
          else if (round.current === mine) setState("heard");
        });
        if (round.current !== mine) return hushSpeaking(id);
        open.current = id;
        await speakSentence(id, words);
        await endSpeaking(id);
      })().catch((e: unknown) => over(String(e)));
    },
    [stop],
  );
  return { state, why, play, stop };
}
