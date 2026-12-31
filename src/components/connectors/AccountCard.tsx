// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One account on a connector's page: its address, a tile for each thing PM can get from it, and under
// them the settings of the tile that is open.

import { useId, type ReactNode, type Ref } from "react";
import { syncPhase, useSyncQueue, type SyncItem } from "../../lib/syncQueue";
import { cn } from "../ui";
import { SyncIconButton } from "./SyncButton";
import { say } from "../../kit/lib/words";

/** How one service of an account stands. `none`: PM doesn't get it from this account. */
export type TileTone = "ok" | "busy" | "attention" | "quiet" | "none";

export interface ServiceTile {
  key: string;
  name: string;
  icon: ReactNode;
  /** A few words under the name. */
  status: string;
  tone: TileTone;
  /** Help mode's entry for it. */
  helpId?: string;
  /** What a link to this service lands on. */
  id?: string;
  /** Its own sync button, where there is something to sync. */
  sync?: SyncItem;
}

const MARK: Record<TileTone, string> = { ok: "✓", busy: "↻", attention: "!", quiet: "", none: "+" };

export function AccountCard({
  name,
  tiles,
  open,
  onOpen,
  panelRef,
  cardRef,
  head,
  foot,
  children,
}: {
  /** The account's address, or a title for the card of an account still to be added. */
  name: string;
  tiles: ServiceTile[];
  /** The tile whose settings show. */
  open: string | null;
  onOpen: (key: string | null) => void;
  /** Where the open settings go, for a caller that draws them from elsewhere. */
  panelRef?: Ref<HTMLDivElement>;
  /** The card itself, for focus to come back to. */
  cardRef?: Ref<HTMLDivElement>;
  /** Over the tiles. */
  head?: ReactNode;
  /** Under the tiles, whichever is open. */
  foot?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  const queue = useSyncQueue();
  const shown = tiles.find((t) => t.key === open);
  return (
    <div
      ref={cardRef}
      role="group"
      aria-labelledby={`${id}-name`}
      tabIndex={cardRef ? -1 : undefined}
      className="conn-card"
    >
      <p id={`${id}-name`} className="conn-card-name">
        {name}
      </p>
      {head}
      <div className="conn-tiles">
        {tiles.map((t) => {
          const phase = t.sync ? syncPhase(queue, t.sync.id) : null;
          // What the queue does with it is newer than what its block last said.
          const tone = phase === "running" ? "busy" : phase === "waiting" ? "quiet" : t.tone;
          const status =
            phase === "running" ? say("Syncing…") : phase === "waiting" ? say("Queued") : t.status;
          return (
            <div
              key={t.key}
              id={t.id}
              className="conn-tile"
              data-tone={tone}
              data-open={t.key === open || undefined}
              data-help={t.helpId}
            >
              <button
                type="button"
                className="conn-tile-open"
                aria-expanded={t.key === open}
                aria-controls={`${id}-panel`}
                onClick={() => onOpen(t.key === open ? null : t.key)}
              >
                <span aria-hidden className="conn-tile-icon">
                  {t.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">{t.name}</span>
                  <span className={cn("conn-tile-status", tone === "attention" && "text-st-due")}>
                    {MARK[tone] && tone !== "none" && (
                      <span aria-hidden className="conn-tile-mark">
                        {MARK[tone]}{" "}
                      </span>
                    )}
                    {status}
                  </span>
                </span>
                {tone === "none" && (
                  <span aria-hidden className="conn-tile-mark">
                    {MARK.none}
                  </span>
                )}
              </button>
              {t.sync && (
                <SyncIconButton
                  items={[t.sync]}
                  label={say("Sync {name}", { name: t.sync.name })}
                />
              )}
            </div>
          );
        })}
      </div>
      {/* Always here, so the button always names something, and what is drawn into it has a place. */}
      <div
        id={`${id}-panel`}
        ref={panelRef}
        role="group"
        aria-label={shown?.name}
        hidden={!shown}
        data-help={shown?.helpId}
        className="conn-panel"
      >
        {shown && children}
      </div>
      {foot}
    </div>
  );
}
