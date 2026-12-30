// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How Settings › Connectors sorts what is connected: by whose it is (Google, Microsoft, Apple) or by what
// it brings (calendar, contacts, files, email). Display-only and per device, as `settingsLayout`.

import { useSyncExternalStore } from "react";

export type ConnectorGrouping = "company" | "kind";

const KEY = "pm.connectors.groupBy";
const CHANGED_EVENT = "pm:settings-changed";
/** What was picked in this window, for a browser that keeps nothing. */
let picked: ConnectorGrouping | null = null;

export function readConnectorGrouping(): ConnectorGrouping {
  try {
    return localStorage.getItem(KEY) === "kind" ? "kind" : "company";
  } catch {
    return picked ?? "company";
  }
}

export function writeConnectorGrouping(by: ConnectorGrouping): void {
  picked = by;
  try {
    localStorage.setItem(KEY, by);
  } catch {
    /* best-effort: it holds for this window */
  }
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

const subscribe = (onChange: () => void) => {
  window.addEventListener(CHANGED_EVENT, onChange);
  return () => window.removeEventListener(CHANGED_EVENT, onChange);
};

/** The grouping in force, live. */
export const useConnectorGrouping = (): ConnectorGrouping =>
  useSyncExternalStore(subscribe, readConnectorGrouping);
