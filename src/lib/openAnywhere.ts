// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Opening PM from anywhere (#1310), the page's side: what can be opened, what a request does here, and
// how a pressed key is written. Rust holds the key and the request (`open_anywhere/`), because it has to
// answer while this page is still behind a lock.

import { useEffect, useRef } from "react";

import { onOpenRequested, takeOpenRequest } from "./ipc";
import type { NavEntryDef, View } from "./nav";
import { subscribeUntilCleanup } from "./subscribe";
import { panelOfTarget, targetOfPanel, USUAL_PANEL } from "./panelParts";
import type { HandedPage, OpenAnywhereStatus, OpenPlace } from "./types";
import { say } from "../kit/lib/words";

/** What a request does in the main window. Windows of their own are opened by Rust and never get here. */
export type OpenAction =
  | { kind: "view"; view: View }
  | { kind: "new-document" }
  | { kind: "to-review" }
  | { kind: "save-link"; page: HandedPage };

const SAVE_LINK = "save-link:";

/** The page the browser handed over (`open_anywhere/handed.rs`), or null. */
function handedPage(word: string): HandedPage | null {
  try {
    const page = JSON.parse(word.slice(SAVE_LINK.length)) as Partial<HandedPage>;
    const { url, title, text } = page;
    return typeof url === "string" && typeof title === "string" && typeof text === "string"
      ? { url, title, text }
      : null;
  } catch {
    return null;
  }
}

/** The action a word names, or null for one this page doesn't know: PM is in front already, as it was. */
export function openAction(word: string, entries: readonly NavEntryDef[]): OpenAction | null {
  if (word === "new-document") return { kind: "new-document" };
  if (word.startsWith(SAVE_LINK)) {
    const page = handedPage(word);
    return page && { kind: "save-link", page };
  }
  // Was a tab until it became a view of Documents; a key or command set up then still goes there.
  if (word === "review") return { kind: "to-review" };
  // A mod that isn't here any more lands on Focus, as any other link to it does (`isReachable`).
  const known = word.startsWith("mod:") || entries.some((e) => e.id === word && !e.requires);
  return known ? { kind: "view", view: word as View } : null;
}

export interface OpenChoice {
  word: string;
  label: string;
}

/** What Settings offers: PM as it was left, the tabs in the order given, then the windows of their own. */
export function openChoices(
  tabs: readonly NavEntryDef[],
  chosen: string,
): { tabs: OpenChoice[]; windows: OpenChoice[]; gone: OpenChoice | null } {
  // The pieces in it are chosen beside this: the word here is the one chosen, or the usual pieces.
  const small = panelOfTarget(chosen) ? chosen : targetOfPanel(USUAL_PANEL);
  const offered = {
    tabs: tabs
      .filter((e) => !e.requires && !e.absent)
      .map((e) => ({ word: e.id as string, label: e.label })),
    windows: [
      { word: small, label: say("A small window with what you tick") },
      { word: "calendar-window", label: say("Calendar, in its own window") },
    ],
  };
  const known =
    chosen === "last" ||
    chosen === "new-document" ||
    [...offered.tabs, ...offered.windows].some((c) => c.word === chosen);
  const label =
    chosen === "review" ? say("To review, in Documents") : say("A tab that isn't here now");
  return { ...offered, gone: known ? null : { word: chosen, label } };
}

/** Where the chosen thing can come up here. The mouse pointer is for the small window alone. */
export const openPlaces = ({ places, target }: Pick<OpenAnywhereStatus, "places" | "target">) =>
  places.filter((p) => p !== "pointer" || panelOfTarget(target) !== null);

/** Where it does: with the pointer chosen, any other window comes to the desktop in front. */
export function openPlace(status: Pick<OpenAnywhereStatus, "places" | "target" | "go">): OpenPlace {
  const places = openPlaces(status);
  if (places.includes(status.go)) return status.go;
  return status.go === "pointer" && places.includes("here") ? "here" : "there";
}

/** The command that opens `word`. */
export const openCommand = (status: Pick<OpenAnywhereStatus, "command">, word: string): string =>
  `${status.command} --open ${word}`;

const MODIFIER_CODE = /^(Control|Shift|Alt|Meta|OS)(Left|Right)?$/;

/** The key an event is, as Rust reads one (`open_anywhere/accelerator.rs`), or null while only modifiers
 *  are down. Whether it can be used is Rust's say. */
export function acceleratorOf(
  e: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
  windows: boolean,
): string | null {
  if (!e.code || MODIFIER_CODE.test(e.code)) return null;
  // Windows registers the letter and the page reports the place on the keyboard, which differ on a
  // French or German layout. macOS registers the place.
  const key = windows && /^[a-z]$/i.test(e.key) ? `Key${e.key.toUpperCase()}` : e.code;
  return [
    e.ctrlKey && say("Ctrl"),
    e.altKey && say("Alt"),
    e.shiftKey && say("Shift"),
    e.metaKey && say("Super"),
    key,
  ]
    .filter(Boolean)
    .join("+");
}

/** Collect what PM was asked to open: as soon as the page is `ready` (past every lock and set-up screen),
 *  and whenever something new is asked for after that. */
export function useOpenRequests(ready: boolean, open: (word: string) => void): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (!ready) return;
    let here = true;
    const collect = () => {
      takeOpenRequest()
        .then((word) => {
          if (here && word) latest.current(word);
        })
        .catch(() => {});
    };
    // Listening first, so nothing asked for in between is missed.
    const stop = subscribeUntilCleanup(() =>
      onOpenRequested(collect).then((unlisten) => {
        if (here) collect();
        return unlisten;
      }),
    );
    return () => {
      here = false;
      stop();
    };
  }, [ready]);
}
