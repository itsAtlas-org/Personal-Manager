// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One account on a connector's page: its address, a tile for each thing PM can get from it, and under
// them the settings of the tile that is open.

import { useId, type ReactNode, type Ref } from "react";
import { cn } from "../ui";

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
}

const MARK: Record<TileTone, string> = { ok: "✓", busy: "↻", attention: "!", quiet: "", none: "+" };

export function AccountCard({
  name,
  tiles,
  open,
  onOpen,
  panelRef,
  cardRef,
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
  /** Under the tiles, whichever is open. */
  foot?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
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
      <div className="conn-tiles">
        {tiles.map((t) => (
          <button
            key={t.key}
            id={t.id}
            type="button"
            className="conn-tile"
            data-tone={t.tone}
            data-help={t.helpId}
            aria-expanded={t.key === open}
            aria-controls={`${id}-panel`}
            onClick={() => onOpen(t.key === open ? null : t.key)}
          >
            <span aria-hidden className="conn-tile-icon">
              {t.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-ink">{t.name}</span>
              <span className={cn("conn-tile-status", t.tone === "attention" && "text-st-due")}>
                {t.status}
              </span>
            </span>
            {MARK[t.tone] && (
              <span aria-hidden className="conn-tile-mark">
                {MARK[t.tone]}
              </span>
            )}
          </button>
        ))}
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
