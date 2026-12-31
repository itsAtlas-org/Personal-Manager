// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One row of Settings → Connectors: who it is, what it brings in, how it stands and one button that
// opens it in place. The body stays mounted while closed (hidden and inert), because the blocks inside
// run syncs, listeners and reads that must not stop when the row is shut.

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useRememberedFold, connectorFoldKey } from "../lib/foldPrefs";
import { formatWhen } from "../lib/format";
import type { RowState } from "./connectorSummary";
import { SyncIconButton } from "./connectors/SyncButton";
import { useAlone } from "./settings/chosenSection";
import { Button, SectionLabel } from "./ui";
import { say, sayCommas } from "../kit/lib/words";

export function ConnectorRow({
  title,
  foldName = title,
  brings,
  namesAreEnough = false,
  icon,
  state,
  id,
  children,
}: {
  title: string;
  /** What the fold is remembered under, when the title has changed since. */
  foldName?: string;
  /** What it brings in, in a few words. */
  brings: string;
  /** Once connected, the names say what it brings in. */
  namesAreEnough?: boolean;
  icon: ReactNode;
  state: RowState;
  /** The row's anchor, for a deep link that lands on it or on something inside it. */
  id?: string;
  children: ReactNode;
}) {
  const [chosen, choose] = useRememberedFold(connectorFoldKey(foldName), false);
  // A deep link opens the row for this visit without changing what the person chose.
  const [landed, setLanded] = useState(false);
  const alone = useAlone(id);
  const open = alone || chosen || landed;
  const wrapper = useRef<HTMLDivElement>(null);
  const target = useRef<Element | null>(null);
  const bodyId = useId();

  // Settings marks the element a link lands on (`pm-locate`); if it is this row or inside it, open.
  useEffect(() => {
    const el = wrapper.current;
    if (!el) return;
    const seen = new MutationObserver(() => {
      const hit = el.classList.contains("pm-locate") ? el : el.querySelector(".pm-locate");
      if (!hit) return;
      target.current = hit;
      setLanded(true);
    });
    seen.observe(el, { attributes: true, attributeFilter: ["class"], subtree: true });
    return () => seen.disconnect();
  }, []);

  // The scroll to something inside a shut row found nothing to move to, so it is done again.
  useLayoutEffect(() => {
    if (landed) target.current?.scrollIntoView?.({ block: "start" });
  }, [landed]);

  const connected = (state?.names.length ?? 0) > 0;
  const names = sayCommas(state?.names ?? []);
  // Open, the accounts are named below, each with what it needs.
  const line = !connected || open ? brings : namesAreEnough ? names : `${names} · ${brings}`;
  const mark = !state
    ? null
    : state.attention
      ? { glyph: "!", word: say("Needs attention"), tone: "text-st-due" }
      : state.syncing
        ? { glyph: "↻", word: say("Syncing…"), tone: "text-ink2" }
        : connected
          ? { glyph: "✓", word: say("Connected"), tone: "text-st-quick" }
          : { glyph: "○", word: say("Not connected"), tone: "text-ink3" };
  const action = open ? say("Close") : connected ? say("Manage") : say("Set up");

  return (
    <div ref={wrapper} id={id} data-settings-section={id ? true : undefined}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
        <span
          aria-hidden
          className="pm-set-rowicon flex h-5 w-5 shrink-0 items-center justify-center text-accent-text"
        >
          {icon}
        </span>
        <div className="min-w-0 flex-1 basis-40">
          <SectionLabel as="h3">{title}</SectionLabel>
          <p className="break-words text-xs text-ink3" title={line}>
            {line}
          </p>
          {/* A problem is never left inside a shut row. */}
          {!open && state?.attention && <p className="text-xs text-st-due">{state.attention}</p>}
        </div>
        <div className="flex shrink-0 flex-col items-end">
          {mark && (
            <span className={`flex items-center gap-1.5 text-sm ${mark.tone}`}>
              <span aria-hidden>{mark.glyph}</span>
              {mark.word}
            </span>
          )}
          {connected && state?.lastSync && (
            <span className="font-num text-xs text-ink3">
              {say("Last synced {lastSync}", { lastSync: formatWhen(state.lastSync) })}
            </span>
          )}
        </div>
        {state && state.syncs.length > 0 && (
          <SyncIconButton
            items={state.syncs}
            label={say("Sync {title}", { title })}
            className="h-9"
          />
        )}
        {!alone && (
          <Button
            variant="secondary"
            className="shrink-0 min-w-[5.5rem]"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label={`${action} ${title}`}
            onClick={() => {
              choose(!open);
              setLanded(false);
            }}
          >
            {action}
          </Button>
        )}
      </div>
      <div id={bodyId} inert={!open} hidden={!open} className="pm-set-rowbody pb-4 pl-8 pt-2">
        {children}
      </div>
    </div>
  );
}
