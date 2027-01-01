// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a press on a mod's line on Focus does, in its panel (#1309) and in the strip (#1272): it opens the
// line's address, through the backend and by PM's rules for a mod's links, or the mod's tab when the line
// has none. In a panel shaped `page` that line opens the mod's page there and then, in the panel.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { openFocusLine } from "../lib/ipc";
import { useModRows } from "../lib/modRows";
import { modsErrorOf } from "../lib/modsTypes";
import type { ModView } from "../lib/nav";
import type { FocusLine, FocusLineOpened } from "../lib/types";
import { ModConfirmDialog } from "./mods/ModConfirmDialog";
import { say } from "../kit/lib/words";

const FAILED = say("Couldn't open that.");

interface OpenFocusLine {
  /** Opens the mod's tab, when it has one. */
  openTab?: () => void;
  /** What a press on this line does, or undefined when there is nothing to open. */
  press: (line: FocusLine) => { act: () => void; title: string } | undefined;
  working: boolean;
  error: string | null;
  /** PM's question before it opens an address, to draw somewhere. */
  question: ReactNode;
}

/** `modId` is null for a line of PM's own, which opens nothing here. */
export function useOpenFocusLine(
  modId: string | null,
  tab: string | null,
  onOpenMod?: (view: ModView) => void,
  openHere?: (line: string) => void,
): OpenFocusLine {
  const row = useModRows().rows.find((r) => r.id === modId);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ line: string; ask: NonNullable<FocusLineOpened["ask"]> }>();
  const [working, setWorking] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const openTab =
    modId !== null && tab !== null && onOpenMod ? () => onOpenMod(`mod:${modId}`) : undefined;

  async function open(line: string, agreed: string | null) {
    if (modId === null) return;
    setWorking(true);
    setError(null);
    let next: typeof ask;
    try {
      const got = await openFocusLine(modId, line, agreed);
      if (!alive.current) return;
      if (got.ask) next = { line, ask: got.ask };
      else if (!got.opened) setError(FAILED);
    } catch (e) {
      if (!alive.current) return;
      setError(modsErrorOf(e)?.message ?? FAILED);
    }
    setAsk(next);
    setWorking(false);
  }

  return {
    openTab,
    press: (line) => {
      if (line.site) {
        return {
          act: () => void open(line.id, null),
          title: say("Open on {site}", { site: line.site }),
        };
      }
      if (openHere) return { act: () => openHere(line.id), title: say("Open it here") };
      return openTab && { act: openTab, title: say("Open {tab}", { tab }) };
    },
    working,
    error,
    question: ask && (
      <ModConfirmDialog
        // A second question (the mod put another address under the line) waits its half second too.
        key={ask.ask.address}
        name={row?.name ?? modId ?? ""}
        tier={row?.tier ?? "third"}
        summary={ask.ask.summary}
        working={working}
        onAnswer={(yes) => (yes ? void open(ask.line, ask.ask.address) : setAsk(undefined))}
      />
    ),
  };
}
