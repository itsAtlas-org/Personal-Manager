// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What each block on Settings → Connectors says about itself, so its closed row can show it. The blocks
// read their own data already (and stay mounted when the row is closed, so their syncs and listeners go
// on), so they tell the row instead of the page asking the backend a second time. Outside the page
// there is nobody to tell and the hook does nothing.

import { createContext, useContext, useEffect } from "react";
import type { SyncItem } from "../lib/syncQueue";

export interface ConnectorSummary {
  /** The accounts, folders or links connected, by name. */
  names: string[];
  /** What needs the person, in a few words. Shown in the closed row. */
  attention?: string | null;
  /** The newest sync among them. */
  lastSync?: string | null;
  syncing?: boolean;
  /** What "Sync everything" asks for here: only what can be synced as it stands. */
  syncs?: SyncItem[];
}

export type ReportSummary = (key: string, summary: ConnectorSummary) => void;

export const ConnectorSummaryContext = createContext<ReportSummary | null>(null);

/** Report a block's state under `key`; `null` until the block has read it. */
export function useConnectorSummary(key: string, summary: ConnectorSummary | null) {
  const report = useContext(ConnectorSummaryContext);
  // Compared as text: a fresh object each render would report each render.
  const said = summary === null ? null : JSON.stringify(summary);
  useEffect(() => {
    if (said !== null) report?.(key, JSON.parse(said) as ConnectorSummary);
  }, [report, key, said]);
}

/** The newest of some times, or null. ISO times sort as text. */
export const newest = (times: (string | null | undefined)[]): string | null =>
  times.reduce<string | null>((a, b) => (b && (a === null || b > a) ? b : a), null);

/** A row's state out of what its blocks said; `null` while none has spoken. */
export function rowState(parts: (ConnectorSummary | undefined)[]) {
  const said = parts.filter((p): p is ConnectorSummary => p !== undefined);
  if (said.length === 0) return null;
  const names = [...new Set(said.flatMap((p) => p.names))];
  const attention = said.map((p) => p.attention).filter((a): a is string => !!a);
  return {
    names,
    attention: [...new Set(attention)].join(". "),
    syncing: said.some((p) => p.syncing),
    syncs: said.flatMap((p) => p.syncs ?? []),
    lastSync: newest(said.map((p) => p.lastSync)),
  };
}

export type RowState = ReturnType<typeof rowState>;
