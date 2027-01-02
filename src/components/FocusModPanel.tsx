// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mod's panel on Focus (#1309): the lines it last sent, drawn by PM as plain text. The mod isn't
// running for it, so the panel says when they came. A press on a line opens its address, through the
// backend and by PM's rules for a mod's links, or the mod's tab when the line has none.
//
// A panel shaped `page` opens the mod's own page in place of its lines instead: a short quiz, say, to do and close
// without leaving Focus. That is the sealed frame of the mod's tab (mods/ModFrame.tsx), behind the same notice, and it is
// there from the press until the panel is closed or Focus is left, so nothing of the mod runs before. The box is as tall
// as the frame, which is as tall as its page says it needs (FOCUS_HEIGHT in mods/modBridge.ts).

import { useState } from "react";

import { formatClockIso, formatDate, formatWhen } from "../lib/format";
import { suspendModFrames } from "../lib/ipc";
import { useModRows } from "../lib/modRows";
import type { ModView } from "../lib/nav";
import type { FocusLine, FocusModPanel as Panel } from "../lib/types";
import { useNowTick } from "../lib/useNowTick";
import { ModFrame } from "./mods/ModFrame";
import { ModName } from "./mods/ModName";
import { ModsDisclaimerGate } from "./mods/ModsDisclaimerGate";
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

/** Whether a line stands there now: a mod can send one for a while ahead (`from`, `until`). */
const stands = ({ from, until }: FocusLine, now: Date): boolean =>
  (from === null || new Date(from) <= now) && (until === null || now < new Date(until));

/** What was opened low on the page is seen whole. At module level, so that it runs once, as the box comes. */
const showWhole = (box: HTMLElement | null) => box?.scrollIntoView?.({ block: "nearest" });

export function FocusModPanel({
  panel,
  onOpenMod,
}: {
  panel: Panel;
  onOpenMod?: (view: ModView) => void;
}) {
  const row = useModRows().rows.find((r) => r.id === panel.mod_id);
  // As in the mod's tab: nothing of it is drawn unless it may run now.
  const runs = row?.state.kind === "running" && row.state.running;
  // The tick moves the panel on; the time itself is read new, as lines can come between two ticks.
  useNowTick();
  const now = new Date();
  // The line whose press opened the mod's page here.
  const [here, setHere] = useState<string | null>(null);
  const line = useOpenFocusLine(
    panel.mod_id,
    panel.tab,
    onOpenMod,
    panel.opens_here && runs ? setHere : undefined,
  );
  /** Let the page save first, as when its tab is left. */
  const close = () => void suspendModFrames("hidden", panel.mod_id).then(() => setHere(null));

  const name = row?.name ?? panel.mod_id;
  // Whose words these are, as a mod may call its panel anything. Atlas's own needn't say it twice.
  const whose = row?.tier !== "first" || modText(name) !== panel.label;
  const at = panel.updated_at;
  const lines = panel.lines.filter((l) => stands(l, now));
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
        {here !== null && runs && (
          <Button variant="secondary" size="sm" onClick={close}>
            {say("Close")}
          </Button>
        )}
        {(here === null || !runs) && line.openTab && (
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
      {here !== null && row && runs ? (
        <ModsDisclaimerGate reading={null}>
          <div ref={showWhole} className="overflow-hidden rounded-lg border border-border">
            <ModFrame
              modId={row.id}
              name={name}
              tier={row.tier}
              onFocus={{ line: here }}
              onClosed={() => setHere(null)}
            />
          </div>
        </ModsDisclaimerGate>
      ) : lines.length === 0 ? (
        <p className="text-sm text-ink3">{say("Nothing here yet.")}</p>
      ) : (
        <ul className="pm-rows pm-ruled flex flex-col gap-1">
          {lines.map((l) => {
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
