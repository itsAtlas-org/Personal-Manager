// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Find does, apart from how it looks: press it, say yes once on this computer, wait for the
// answer, move through the matches, pick one. Shared by an editor row (`PlaceField`) and the
// record's Find on map (`FindOnMap`), which differ only in what a pick does.
//
// Nothing is sent until Find is pressed (or Enter in a field that shows it), never while typing and
// never on save. The answer is one of: the disclosure to read first (this computer hasn't said yes),
// a list of at most six matches, "no places found", or the quiet failure. A change to the text closes
// whatever is showing and drops an answer still on its way, so a list never belongs to older words.

import { useCallback, useEffect, useRef, useState } from "react";
import { searchPlaces, setPlaceLookup } from "../../lib/ipc";
import { searchLanguage } from "../../lib/places";
import {
  refreshPlaceSearch,
  setPlaceSearchState,
  usePlaceSearchState,
} from "../../lib/placeSearchState";
import type { PlaceMatch, PlaceSearchState } from "../../lib/types";

export type FindPhase =
  /** Nothing showing. */
  | "idle"
  /** The first press on this computer: what is sent, to whom, with Find and Cancel. */
  | "ask"
  | "busy"
  | "list"
  /** The search worked and found nothing. */
  | "none"
  /** It couldn't be reached; the field is plain text as before. */
  | "failed";

export interface PlaceFind {
  /** The shared switch, service and yes; null until it is read (Find isn't drawn). */
  state: PlaceSearchState | null;
  /** Whether Find is drawn: the search is on in Settings. */
  shown: boolean;
  phase: FindPhase;
  matches: readonly PlaceMatch[];
  /** The highlighted match, or -1: Enter only picks what the person has moved to. */
  active: number;
  /** Where the search would go, for the disclosure. */
  host: string;
  press: () => void;
  agree: () => void;
  cancel: () => void;
  close: () => void;
  /** Move the highlight (wraps). */
  move: (by: 1 | -1) => void;
  setActive: (i: number) => void;
  /** Pick the highlighted match; false when none is highlighted. */
  pickActive: () => boolean;
  pick: (m: PlaceMatch) => void;
}

/** The ids that tie a field to its dropdown and each option (`aria-controls`, `aria-activedescendant`). */
export const listId = (id: string) => `${id}-matches`;
export const optionId = (id: string, i: number) => `${id}-match-${i}`;

function hostOf(service: string): string {
  try {
    return new URL(service).host;
  } catch {
    return service;
  }
}

/** `text` is what Find would send; `onPick` receives the match chosen. */
export function usePlaceFind(text: string, onPick: (m: PlaceMatch) => void): PlaceFind {
  const state = usePlaceSearchState();
  const [phase, setPhase] = useState<FindPhase>("idle");
  const [matches, setMatches] = useState<readonly PlaceMatch[]>([]);
  const [active, setActive] = useState(-1);
  const [askedHost, setAskedHost] = useState("");
  const sent = useRef(0);
  const live = useRef(true);
  const latest = useRef({ text, onPick });
  latest.current = { text, onPick };

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // New words: whatever is showing was for the old ones.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    sent.current += 1;
    setPhase("idle");
    setMatches([]);
    setActive(-1);
  }, [text]);

  const run = useCallback(() => {
    const n = ++sent.current;
    setPhase("busy");
    setMatches([]);
    setActive(-1);
    // Through a promise, so a failure to even call is the same quiet failure.
    Promise.resolve()
      .then(() => searchPlaces(latest.current.text, searchLanguage()))
      .then(
        (answer) => {
          if (n !== sent.current || !live.current) return;
          switch (answer.status) {
            case "found":
              setMatches(answer.matches);
              setPhase(answer.matches.length > 0 ? "list" : "none");
              break;
            case "needs_consent":
              setAskedHost(answer.host);
              setPhase("ask");
              break;
            case "off":
              // Settings turned it off since this was read: Find goes away.
              refreshPlaceSearch();
              setPhase("idle");
              break;
            case "empty":
              setPhase("idle");
              break;
            default:
              setPhase("failed");
          }
        },
        () => {
          if (n === sent.current && live.current) setPhase("failed");
        },
      );
  }, []);

  const press = useCallback(() => {
    if (latest.current.text.trim() === "") return;
    if (!state?.on) return;
    // A search is already on its way: pressing again (Enter works while the button is disabled)
    // would send the same text twice.
    if (phase === "busy") return;
    if (!state.agreed) {
      sent.current += 1;
      setAskedHost(hostOf(state.service));
      setPhase("ask");
      return;
    }
    run();
  }, [state, run, phase]);

  const agree = useCallback(() => {
    if (!state) return;
    Promise.resolve()
      .then(() => setPlaceLookup(true))
      .then(
        (yes) => {
          if (!live.current) return;
          if (!yes) {
            setPhase("failed");
            return;
          }
          setPlaceSearchState({ ...state, agreed: true });
          run();
        },
        () => {
          if (live.current) setPhase("failed");
        },
      );
  }, [state, run]);

  const close = useCallback(() => {
    sent.current += 1;
    setPhase("idle");
    setMatches([]);
    setActive(-1);
  }, []);

  const move = useCallback(
    (by: 1 | -1) => {
      const n = matches.length;
      if (n === 0) return;
      setActive((a) => (by === 1 ? (a + 1) % n : a <= 0 ? n - 1 : a - 1));
    },
    [matches.length],
  );

  const pick = useCallback((m: PlaceMatch) => {
    sent.current += 1;
    setPhase("idle");
    setMatches([]);
    setActive(-1);
    latest.current.onPick(m);
  }, []);

  const pickActive = useCallback(() => {
    const m = phase === "list" ? matches[active] : undefined;
    if (!m) return false;
    pick(m);
    return true;
  }, [phase, matches, active, pick]);

  return {
    state,
    shown: state?.on === true,
    phase,
    matches,
    active,
    host: askedHost,
    press,
    agree,
    cancel: close,
    close,
    move,
    setActive,
    pickActive,
    pick,
  };
}
