// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the frame draws: the map under the kit's providers, and the one right-click menu host a frame has.

import { ContextMenuHost, ThemeProvider, type ThemeStore } from "../../../../src/kit";
import { PeopleMap } from "../components/PeopleMap";
import type { MapStore } from "../people/store";

export function App({ theme, store }: { theme: ThemeStore; store: MapStore }) {
  return (
    <ThemeProvider store={theme}>
      <div className="flex h-full min-w-0 flex-col">
        <PeopleMap store={store} />
      </div>
      {/* Nothing here is a link, so there is nothing to open. */}
      <ContextMenuHost openUrl={() => {}} />
    </ThemeProvider>
  );
}
