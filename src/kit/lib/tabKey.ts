// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Whether a key press is Tab or Shift+Tab, for a listener added to the page itself. WebKitGTK (PM on
 * Linux) calls Shift+Tab "Unidentified", because GTK gives it a key of its own (ISO_Left_Tab), so there
 * only the physical key tells. React's own key events say "Tab" already: it goes by the keyCode when a
 * key is unidentified.
 */
export function isTabKey(e: { key: string; code: string }): boolean {
  return e.key === "Tab" || (e.key === "Unidentified" && e.code === "Tab");
}
