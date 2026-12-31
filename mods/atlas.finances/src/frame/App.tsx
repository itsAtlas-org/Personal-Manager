// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the frame draws: the page under the kit's providers, the one right-click menu host a frame has,
// and the notice of what went wrong, which stands under the page and never over it.

import { Button, ContextMenuHost, ThemeProvider, type ThemeStore } from "../../../../src/kit";
import { FinancesView } from "../components/FinancesView";
import { useMoney } from "../components/useMoney";
import type { MoneyStore } from "../money/types";
import { useRegionLocale } from "../../../../src/kit/lib/region";
import { say } from "../../../../src/kit/lib/words";

function Notice({ store }: { store: MoneyStore }) {
  const { notice } = useMoney(store);
  if (notice === null) return null;
  return (
    <div
      role="status"
      className="mx-3 mb-3 flex shrink-0 items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 text-sm text-ink2"
    >
      <span className="min-w-0 break-words">{notice}</span>
      <Button
        variant="tertiary"
        size="xs"
        className="shrink-0"
        onClick={() => store.dismissNotice()}
      >
        {say("Dismiss")}
      </Button>
    </div>
  );
}

export function App({ theme, store }: { theme: ThemeStore; store: MoneyStore }) {
  // Drawn again when PM's region format changes.
  useRegionLocale();
  return (
    <ThemeProvider store={theme}>
      <div className="flex h-full min-w-0 flex-col">
        <FinancesView store={store} />
        <Notice store={store} />
      </div>
      {/* Nothing here is a link, so there is nothing to open. */}
      <ContextMenuHost openUrl={() => {}} />
    </ThemeProvider>
  );
}
