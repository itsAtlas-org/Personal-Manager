// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Some words in a voice, to hear it in Settings → Voice: the one that is chosen, or one that could be.

import { useCallback, useEffect, useRef, useState } from "react";

import { appLanguage, say } from "../../kit/lib/words";
import { hushSpeaking, hearVoice } from "../ipc";
import type { Tone, VoiceTrying } from "../types";

/** What it says. The tones are for a voice that can, and no other one is told them. */
const WORDS: [Tone | null, string][] = [
  ["warm", say("Hello, this is how I sound.")],
  [null, say("You have two meetings today, and the first one begins at ten.")],
  ["cheerful", say("After that, the day is yours.")],
];

export interface Sample {
  /** Which voice is being heard, or is on its way. */
  on: string | null;
  /** It is heard by now. */
  heard: boolean;
  /** The one that couldn't be heard, and why. */
  failed: { name: string; why: string } | null;
  /** `name` is any that tells it from the others. */
  play: (name: string, trying: VoiceTrying) => void;
  /** All of it, or only the one with that name. */
  stop: (name?: string) => void;
  /** Nobody is told any more why the one with that name couldn't be heard. */
  forget: (name: string) => void;
}

export function useSample(): Sample {
  const [now, setNow] = useState<{ on: string | null; heard: boolean }>({ on: null, heard: false });
  const [failed, setFailed] = useState<Sample["failed"]>(null);
  /** Counts up with each one, and when it is stopped: what comes of an earlier one is for nobody. */
  const round = useRef(0);
  const open = useRef<number | null>(null);
  const playing = useRef<string | null>(null);

  const stop = useCallback((name?: string) => {
    if (name !== undefined && name !== playing.current) return;
    playing.current = null;
    round.current += 1;
    if (open.current !== null) void hushSpeaking(open.current).catch(() => {});
    open.current = null;
    setNow({ on: null, heard: false });
  }, []);
  // Nobody hears it out on another page.
  useEffect(() => () => stop(), [stop]);
  const forget = useCallback(
    (name: string) => setFailed((before) => (before?.name === name ? null : before)),
    [],
  );

  const play = useCallback(
    (name: string, trying: VoiceTrying) => {
      stop();
      const mine = round.current;
      const over = (trouble: string | null) => {
        if (round.current !== mine) return;
        open.current = null;
        playing.current = null;
        setNow({ on: null, heard: false });
        if (trouble !== null) setFailed({ name, why: trouble });
        round.current += 1;
      };
      playing.current = name;
      setFailed(null);
      setNow({ on: name, heard: false });
      hearVoice(appLanguage().slice(0, 2), trying, WORDS, (event) => {
        if (event.kind === "over") over(event.why);
        else if (round.current === mine) setNow({ on: name, heard: true });
      }).then(
        ({ id }) => {
          if (round.current === mine) open.current = id;
          else void hushSpeaking(id).catch(() => {});
        },
        (e: unknown) => over(String(e)),
      );
    },
    [stop],
  );
  return { ...now, failed, play, stop, forget };
}
