// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the frame draws: the news under the kit's providers, the one right-click menu host a frame has,
// and the notices. A notice stands under the page and not over it, so it never hides a story.

import { Button, ContextMenuHost, ThemeProvider, type ThemeStore } from "../../../../src/kit";
import { NewsView } from "../components/NewsView";
import { useNews } from "../components/useNews";
import { dismissLinkFailure, openLink, useLinkFailure } from "../lib/links";
import type { NewsStore } from "../news/types";
import { useRegionLocale } from "../../../../src/kit/lib/region";
import { say } from "../../../../src/kit/lib/words";

function Notice({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div
      role="status"
      className="mx-3 mb-3 flex shrink-0 items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 text-sm text-ink2"
    >
      <span className="min-w-0 break-words">{text}</span>
      <Button variant="tertiary" size="xs" className="shrink-0" onClick={onDismiss}>
        {say("Dismiss")}
      </Button>
    </div>
  );
}

/** What wasn't kept, and a link that did not open, each in one bar until it is dismissed. */
function Notices({ store }: { store: NewsStore }) {
  const { notice } = useNews(store);
  const link = useLinkFailure();
  return (
    <>
      {notice !== null && <Notice text={notice} onDismiss={() => store.dismissNotice()} />}
      {link !== null && <Notice text={link} onDismiss={dismissLinkFailure} />}
    </>
  );
}

export function App({ theme, store }: { theme: ThemeStore; store: NewsStore }) {
  // Drawn again when PM's region format changes.
  useRegionLocale();
  return (
    <ThemeProvider store={theme}>
      <div className="flex h-full min-w-0 flex-col">
        <NewsView store={store} />
        <Notices store={store} />
      </div>
      <ContextMenuHost openUrl={openLink} />
    </ThemeProvider>
  );
}
