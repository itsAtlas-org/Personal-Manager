// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Atlas's own mods that PM has a picture for. The pictures themselves are in src/styles/shell.css
// (`--tab-icon`), beside those of PM's own tabs, so that a mod's tab and its row in the Mods tab show the
// same one. scripts/mod-icons.test.mjs holds this list, the style sheet and the mods/ folder together.

const DRAWN: ReadonlySet<string> = new Set([
  "atlas.finances",
  "atlas.health",
  "atlas.map",
  "atlas.meetings",
  "atlas.news",
  "atlas.people-map",
  "atlas.pinboard",
  "atlas.quotes",
  "atlas.remember",
  "atlas.travel",
  "atlas.voice",
  "atlas.world-map",
]);

export function hasDrawnIcon(modId: string): boolean {
  return DRAWN.has(modId);
}
