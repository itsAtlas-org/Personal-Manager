// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mod's panel on Focus (#1309): the lines it last sent, drawn by PM as plain text. The mod isn't
// running for it, so the panel says when they came. A press on a line opens its address, through the
// backend and by PM's rules for a mod's links, or the mod's tab when the line has none.

import { formatClockIso, formatDate, formatWhen } from "../lib/format";
import { useModRows } from "../lib/modRows";
import type { ModView } from "../lib/nav";
import type { FocusModPanel as Panel } from "../lib/types";
import { useNowTick } from "../lib/useNowTick";
import { ModName } from "./mods/ModName";
import { modText } from "./mods/modText";
import { Button, Callout } from "./ui";
import { useOpenFocusLine } from "./useOpenFocusLine";
import { say, sayWith } from "../kit/lib/words";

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
  const line = useOpenFocusLine(panel.mod_id, panel.tab, onOpenMod);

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
                {sayWith("From {mod}", { mod: <ModName name={name} /> })}
                {at && ", "}
              </>
            )}
            {at && (
              <span title={formatWhen(at)}>
                {whose
                  ? say("updated {at}", { at: since(at, now) })
                  : say("Updated {at}", { at: since(at, now) })}
              </span>
            )}
          </span>
        </div>
        {line.openTab && (
          <Button
            variant="tertiary"
            size="sm"
            onClick={line.openTab}
            title={say("Open {tab}", { tab: panel.tab })}
          >
            {say("Open")}
          </Button>
        )}
      </div>
      {line.error && (
        <Callout as="p" className="mb-2">
          {line.error}
        </Callout>
      )}
      {panel.lines.length === 0 ? (
        <p className="text-sm text-ink3">{say("Nothing here yet.")}</p>
      ) : (
        <ul className="pm-rows pm-ruled flex flex-col gap-1">
          {panel.lines.map((l) => {
            const press = line.press(l);
            const words = (
              <>
                {l.text}
                {l.detail && (
                  <span className="ml-2 inline-block text-xs text-ink3">{l.detail}</span>
                )}
              </>
            );
            return (
              <li key={l.id} className="py-0.5">
                {press ? (
                  <button
                    type="button"
                    onClick={press.act}
                    disabled={line.working}
                    title={press.title}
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
      {line.question}
    </section>
  );
}
