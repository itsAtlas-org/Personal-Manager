// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the frame draws: the map under the kit's theme, and the one right-click menu host a frame has. That
// host is given no way to open a link: this mod may not, and says where its map comes from in PM's Help.

import { ContextMenuHost, ThemeProvider } from "../../../../src/kit";
import { WorldMap } from "../components/WorldMap";
import type { MapStore } from "../lib/store";
import type { StartEngine } from "../map/engine";
import type { FrameThemeStore } from "./theme";

export function App({
  theme,
  store,
  startEngine,
}: {
  theme: FrameThemeStore;
  store: MapStore;
  startEngine: StartEngine;
}) {
  return (
    <ThemeProvider store={theme}>
      <WorldMap store={store} theme={theme} startEngine={startEngine} />
      <ContextMenuHost />
    </ThemeProvider>
  );
}
