// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the frame draws: the page, or the short quiz when it stands on Focus, under the kit's providers, with the one
// right-click menu host a frame has and the notice of what went wrong, which stands under the page and never over it.

import { Button, ContextMenuHost, ThemeProvider, type ThemeStore } from "../../../../src/kit";
import { useRegionLocale } from "../../../../src/kit/lib/region";
import { say } from "../../../../src/kit/lib/words";
import { FocusQuiz } from "../components/FocusQuiz";
import { RememberView } from "../components/RememberView";
import { useRemember } from "../components/useRemember";
import type { RememberStore } from "../recall/store";

function Notice({ store }: { store: RememberStore }) {
  const { notice } = useRemember(store);
  if (notice === null) return null;
  return (
    <div
      role="status"
      className="mx-3 mb-3 flex shrink-0 items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 text-sm text-ink2"
    >
      <span className="min-w-0 break-words">{notice}</span>
      <Button variant="tertiary" size="xs" className="shrink-0" onClick={store.dismissNotice}>
        {say("Dismiss")}
      </Button>
    </div>
  );
}

export function App({
  theme,
  store,
  line,
}: {
  theme: ThemeStore;
  store: RememberStore;
  /** The line that was pressed, when this stands in the panel on Focus. */
  line: string | null;
}) {
  // Drawn again when PM's region format changes.
  useRegionLocale();
  return (
    <ThemeProvider store={theme}>
      <div className="flex h-full min-w-0 flex-col">
        {line === null ? (
          <RememberView store={store} />
        ) : (
          <FocusQuiz store={store} line={line} now={Date.now} />
        )}
        <Notice store={store} />
      </div>
      {/* Nothing here is a link, so there is nothing to open. */}
      <ContextMenuHost openUrl={() => {}} />
    </ThemeProvider>
  );
}
