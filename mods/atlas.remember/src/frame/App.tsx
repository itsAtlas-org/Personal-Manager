// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the frame draws: the page, or the short quiz when it stands on Focus, under the kit's providers, with the one
// right-click menu host a frame has and the notice of what went wrong, which stands under the page and never over it.

import { useEffect, useRef, type ReactNode } from "react";
import { Button, ContextMenuHost, ThemeProvider, type ThemeStore } from "../../../../src/kit";
import { useRegionLocale } from "../../../../src/kit/lib/region";
import { say } from "../../../../src/kit/lib/words";
import { FocusQuiz } from "../components/FocusQuiz";
import { RememberView } from "../components/RememberView";
import { useRemember } from "../components/useRemember";
import { sayHeight } from "../lib/pm";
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

/** What stands on Focus is as tall as it is, and PM's box goes by that. What is taller than PM's box gets scrolls. */
function AsTallAsItIs({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = inner.current;
    if (box === null || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() =>
      sayHeight(Math.ceil(box.getBoundingClientRect().height)),
    );
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  return (
    <div className="pm-scrollbars h-full overflow-y-auto">
      <div ref={inner} className="flow-root">
        {children}
      </div>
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
      {line === null ? (
        <div className="flex h-full min-w-0 flex-col">
          <RememberView store={store} />
          <Notice store={store} />
        </div>
      ) : (
        <AsTallAsItIs>
          <FocusQuiz store={store} line={line} now={Date.now} />
          <Notice store={store} />
        </AsTallAsItIs>
      )}
      {/* Nothing here is a link, so there is nothing to open. */}
      <ContextMenuHost openUrl={() => {}} />
    </ThemeProvider>
  );
}
