// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole UI of the always-on-top briefing window (the `briefing` webview, opened from the tray
// or from Settings → "Always on top").
//
// Deliberately tiny. It is NOT `<App/>`: booting the real app in a second webview would repeat the
// whole startup batch — vault + lock status, the shared-vault list, the 15-minute calendar poll, the
// resume effects, the activity throttle — in a window showing one card and one line to type in. `main.tsx` branches on the
// `?window=briefing` query and renders this instead, with `App` behind a lazy import so this root
// never even downloads the main bundle.
//
// THE INVARIANT: everything here calls PM's own `#[tauri::command]`s and nothing else. Those are not
// ACL-gated (PM ships no app ACL manifest), which is why this window needs no capability entry for
// its data. `plugin:`-prefixed calls — `getCurrentWindow().hide()`, `listen()`, `emit()`, dialog,
// process — ARE gated and would fail at runtime with nothing in `just check` catching it. The Rust
// side (tray.rs) owns showing, hiding and closing this window; the one plugin permission it holds is
// window dragging, granted narrowly in capabilities/briefing.json.
//
// Both providers below were checked against that rule: ThemeProvider uses only getPref/setPref and
// UserTimeProvider (with no `surface`, so it neither writes the zone nor asks the OS for it) only
// get_time_zone_setting — app commands, both.

import { BriefingProvider, useBriefing } from "./lib/briefing";
import { Briefing } from "./components/Briefing";
import { FocusBox } from "./components/FocusBox";
import {
  UnderVaultChangeCover,
  VaultChangeCover,
  VaultChangeFailedStrip,
} from "./components/VaultChange";
import { closeBriefingWindow, showInMainWindow, showMainWindow } from "./lib/ipc";
import { ThemeProvider, UserTimeProvider } from "./theme";
import { ErrorBoundary } from "./components/ui";
import { useEdgeResizeCursor } from "./components/ui/useEdgeResizeCursor";
import { showLinkFailure } from "./lib/linkFailure";
import { useTargetOpener } from "./lib/targets";
import { useExternalLinks } from "./lib/useExternalLinks";

/** The Focus tab's box, under the briefing. What it opens is the main window's to show, so a question or a
 *  project goes there through Rust (`show_in_main_window`): this window may not send events. */
function PopoverBox() {
  const { refresh } = useBriefing();
  return (
    <FocusBox
      compact
      onAsk={(question) => showInMainWindow({ view: "chat", question })}
      onOpenProject={(project) => showInMainWindow({ view: "project", project })}
      // As on the Focus tab: what was marked done leaves the briefing, in every window that shows it.
      onResolved={() => void refresh()}
    />
  );
}

/** What a line of the briefing is about opens in the main window, for the same reason as the box's. */
function openInMain(target: string) {
  void showInMainWindow({ view: "open", target }).catch((e: unknown) =>
    showLinkFailure(typeof e === "string" ? e : "PM couldn't open that."),
  );
}

export function PopoverRoot() {
  useTargetOpener(openInMain);
  // This window is frameless AND resizable, so on Linux it had the same invisible edges the main
  // window did — up to Tauri 2.11 the GTK path performed the resize but never set a cursor (2.12
  // sets one itself; see useEdgeResizeCursor.ts). It does not mount
  // TitleBar, so it did not inherit the fix. The hook's `isMaximized` read is the one extra plugin
  // permission granted in capabilities/briefing.json; `onResized` rides the listen permission that
  // was already there.
  useEdgeResizeCursor();
  // The briefing body is Markdown, so `rehype-external-links` stamps `target="_blank"` on every
  // absolute link in it — including the bare-URL autolinks remark-gfm makes from model prose. This
  // window is not App, so it did not inherit App's interceptor and every one of those links was
  // silently dead. `open_url` is a PM app command, not a plugin call, so capabilities/briefing.json
  // is untouched by mounting this.
  useExternalLinks();
  return (
    <ThemeProvider>
      <UserTimeProvider>
        {/* autoRefresh off: the main window's provider owns the launch check. Since #540 the
            backend is single-flighted, so a second check here would fold rather than race — but a
            window this small still shouldn't be the one deciding when the model runs. It shows
            what is stored, follows `briefing://updated` for regenerations it didn't start, and
            calls the model only when the user clicks its own Refresh. */}
        <BriefingProvider autoRefresh={false}>
          <div className="flex h-full flex-col bg-panel text-ink">
            {/* The window is frameless, so this strip is what drags it. `data-tauri-drag-region` is
                the one plugin-backed thing this root uses; capabilities/briefing.json grants it. The
                title matches the in-app floating panel's word-for-word — same content, same name,
                wherever it's shown. */}
            <div
              data-tauri-drag-region
              className="flex shrink-0 cursor-grab items-center justify-between gap-2 border-b border-border px-3 py-1.5 active:cursor-grabbing"
            >
              <span data-tauri-drag-region className="font-head text-sm font-semibold text-ink">
                Today's briefing
              </span>
              {/* Both buttons live INSIDE the drag strip and deliberately carry no
                  `data-tauri-drag-region` — the ✕ already proves a real <button> in here still gets
                  its clicks. "Open PM" leaves this window where it is: it is a persistent
                  always-on-top panel, so dismissing it on every use would fight what it is for. */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void showMainWindow().catch(() => {})}
                  // Named by its visible words, "Open PM" (Label in Name): no aria-label. The
                  // title says what it does, as the description.
                  title="Bring the Personal Manager window to the front"
                  className="rounded-[var(--radius-sm)] px-1.5 text-xs text-ink4 hover:bg-surface hover:text-ink"
                >
                  Open PM
                </button>
                {/* Closing hides the window AND switches the setting off, so it doesn't come back on
                    the next launch claiming to be on top. Rust owns both halves: this root can't hide
                    its own window (no capability) and the main window can't see this click. */}
                <button
                  type="button"
                  onClick={() => void closeBriefingWindow().catch(() => {})}
                  title="Close the briefing window"
                  aria-label="Close the briefing window"
                  className="rounded-[var(--radius-sm)] px-1.5 text-xs text-ink4 hover:bg-surface hover:text-ink"
                >
                  <span aria-hidden="true">✕</span>
                </button>
              </div>
            </div>
            <VaultChangeFailedStrip canRestart={false} />
            {/* overflow-hidden, not -y-auto: with `fill` the Briefing owns its own scroller, and
                nesting two would give this frameless window a second scrollbar. */}
            <UnderVaultChangeCover className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="min-h-0 flex-1 overflow-hidden px-3 py-2">
                {/* The body only — the drag strip above stays outside, so a throw in the briefing
                    can never take this frameless window's only way to be moved or closed. */}
                <ErrorBoundary what="The briefing">
                  <Briefing variant="panel" fill />
                </ErrorBoundary>
              </div>
              {/* Always in reach, however long the briefing above it is. While it asks for a yes it
                  takes what room that needs, so the two answers are on screen at the window's smallest
                  too, and the briefing gives way until one is pressed. */}
              <div className="max-h-full shrink-0 overflow-y-auto border-t border-border px-3 py-2">
                <ErrorBoundary what="The Focus box">
                  <PopoverBox />
                </ErrorBoundary>
              </div>
            </UnderVaultChangeCover>
          </div>
          {/* This window's commands are held during a change of the vault too (lib/ipc), so it says so. */}
          <VaultChangeCover canQuit={false} />
        </BriefingProvider>
      </UserTimeProvider>
    </ThemeProvider>
  );
}
