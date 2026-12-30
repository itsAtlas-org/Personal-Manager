// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mod's panel on Focus (#1309): the lines it last sent, drawn by PM as plain text. The mod isn't
// running for it, so the panel says when they came. A press on a line opens its address, through the
// backend and by PM's rules for a mod's links, or the mod's tab when the line has none.

import { useEffect, useRef, useState } from "react";
import { openFocusLine } from "../lib/ipc";
import { formatClockIso, formatDate, formatWhen } from "../lib/format";
import { useModRows } from "../lib/modRows";
import { modsErrorOf } from "../lib/modsTypes";
import type { ModView } from "../lib/nav";
import type { FocusLineOpened, FocusModPanel as Panel } from "../lib/types";
import { useNowTick } from "../lib/useNowTick";
import { ModConfirmDialog } from "./mods/ModConfirmDialog";
import { ModName } from "./mods/ModName";
import { modText } from "./mods/modText";
import { Button, Callout } from "./ui";

const FAILED = "Couldn't open that.";

/** When the lines came: the time alone on the day itself. */
function since(at: string, now: Date): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const clock = formatClockIso(at);
  return d.toDateString() === now.toDateString() ? clock : `${formatDate(at)} ${clock}`;
}

export function FocusModPanel({
  panel,
  onOpenMod,
}: {
  panel: Panel;
  onOpenMod?: (view: ModView) => void;
}) {
  const row = useModRows().rows.find((r) => r.id === panel.mod_id);
  const now = useNowTick();
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ line: string; ask: NonNullable<FocusLineOpened["ask"]> }>();
  const [working, setWorking] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const openTab =
    panel.tab !== null && onOpenMod ? () => onOpenMod(`mod:${panel.mod_id}`) : undefined;

  async function open(line: string, agreed: string | null) {
    setWorking(true);
    setError(null);
    let next: typeof ask;
    try {
      const got = await openFocusLine(panel.mod_id, line, agreed);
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

  const name = row?.name ?? panel.mod_id;
  // Whose words these are, as a mod may call its panel anything. Atlas's own needn't say it twice.
  const whose = row?.tier !== "first" || modText(name) !== panel.label;
  const at = panel.updated_at;
  return (
    <section className="pm-sec pm-mod-panel mb-6" aria-label={panel.label}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h2 className="pm-h2 break-words">{panel.label}</h2>
          <span className="text-xs text-ink3">
            {whose && (
              <>
                From <ModName name={name} />
                {at && ", "}
              </>
            )}
            {at && (
              <span title={formatWhen(at)}>
                {whose ? "updated" : "Updated"} {since(at, now)}
              </span>
            )}
          </span>
        </div>
        {openTab && (
          <Button variant="tertiary" size="sm" onClick={openTab} title={`Open ${panel.tab}`}>
            Open
          </Button>
        )}
      </div>
      {error && (
        <Callout as="p" className="mb-2">
          {error}
        </Callout>
      )}
      {panel.lines.length === 0 ? (
        <p className="text-sm text-ink3">Nothing here yet.</p>
      ) : (
        <ul className="pm-rows pm-ruled flex flex-col gap-1">
          {panel.lines.map((line) => {
            const press = line.site ? () => void open(line.id, null) : openTab;
            const words = (
              <>
                {line.text}
                {line.detail && (
                  <span className="ml-2 inline-block text-xs text-ink3">{line.detail}</span>
                )}
              </>
            );
            return (
              <li key={line.id} className="py-0.5">
                {press ? (
                  <button
                    type="button"
                    onClick={press}
                    disabled={working}
                    title={line.site ? `Open on ${line.site}` : `Open ${panel.tab}`}
                    className="w-full min-w-0 break-words text-left text-sm text-ink hover:text-accent-text"
                  >
                    {words}
                  </button>
                ) : (
                  <p className="break-words text-sm text-ink">{words}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {ask && (
        <ModConfirmDialog
          // A second question (the mod put another address under the line) waits its half second too.
          key={ask.ask.address}
          name={name}
          tier={row?.tier ?? "third"}
          summary={ask.ask.summary}
          working={working}
          onAnswer={(yes) => (yes ? void open(ask.line, ask.ask.address) : setAsk(undefined))}
        />
      )}
    </section>
  );
}
