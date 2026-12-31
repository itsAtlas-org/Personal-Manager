// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the frame draws: the list under the kit's providers, the one right-click menu host a frame has, and
// the notice, which stands under the page and not over it.

import { useSyncExternalStore } from "react";
import { Button, ContextMenuHost, ThemeProvider, type ThemeStore } from "../../../../src/kit";
import { QuotesView } from "../components/QuotesView";
import type { QuotesStore } from "../quotes/store";
import { say } from "../../../../src/kit/lib/words";

function NoticeBar({ store }: { store: QuotesStore }) {
  const { notice } = useSyncExternalStore(store.subscribe, store.get);
  if (notice === null) return null;
  return (
    <div
      role="status"
      className="mx-3 mb-3 flex shrink-0 items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 text-sm text-ink2"
    >
      <span className="min-w-0 break-words">{notice.text}</span>
      <span className="flex shrink-0 gap-1">
        {notice.undo && (
          <Button variant="secondary" size="xs" onClick={notice.undo}>
            {say("Undo")}
          </Button>
        )}
        <Button variant="tertiary" size="xs" onClick={() => store.dismissNotice()}>
          {say("Dismiss")}
        </Button>
      </span>
    </div>
  );
}

export function App({ theme, store }: { theme: ThemeStore; store: QuotesStore }) {
  return (
    <ThemeProvider store={theme}>
      <div className="flex h-full min-w-0 flex-col">
        <QuotesView store={store} />
        <NoticeBar store={store} />
      </div>
      <ContextMenuHost />
    </ThemeProvider>
  );
}
