// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the frame draws: the page under the kit's providers, and the one right-click menu host a frame has.

import { ContextMenuHost, ThemeProvider, type ThemeStore } from "../../../../src/kit";
import { HealthView } from "../components/HealthView";
import type { HealthStore } from "../health/store";

export function App({ theme, store }: { theme: ThemeStore; store: HealthStore }) {
  return (
    <ThemeProvider store={theme}>
      <div className="flex h-full min-w-0 flex-col">
        <HealthView store={store} />
      </div>
      {/* Nothing here is a link, so there is nothing to open. */}
      <ContextMenuHost openUrl={() => {}} />
    </ThemeProvider>
  );
}
