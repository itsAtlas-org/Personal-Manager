// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole UI of the always-on-top briefing window (the `briefing` webview, opened from the tray,
// from Settings → "Always on top", or with the key of "Open PM from anywhere").
//
// It shows the briefing with the Focus box under it, or the pieces that were ticked for the key: any of the
// briefing, today's tasks, Upcoming and the assistant (`lib/panelParts`). Rust keeps which
// (`open_anywhere::panel`), so a window that is open already changes when it is asked for something else.
//
// Deliberately tiny. It is NOT `<App/>`: booting the real app in a second webview would repeat the
// whole startup batch — vault + lock status, the shared-vault list, the 15-minute calendar poll, the
// resume effects, the activity throttle — in a window showing a card or two and one line to type in. `main.tsx` branches on the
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

import { lazy, Suspense, useEffect, useState } from "react";
import { BriefingProvider, useBriefing } from "./lib/briefing";
import { Briefing } from "./components/Briefing";
import { FocusBox } from "./components/FocusBox";
import {
  UnderVaultChangeCover,
  VaultChangeCover,
  VaultChangeFailedStrip,
} from "./components/VaultChange";
import {
  closeBriefingWindow,
  getBriefingPanel,
  onBriefingPanel,
  showInMainWindow,
  showMainWindow,
} from "./lib/ipc";
import {
  panelTitle,
  readPanel,
  USUAL_PANEL,
  type Panel,
  type PanelReplies,
} from "./lib/panelParts";
import { subscribeUntilCleanup } from "./lib/subscribe";
import { ThemeProvider, UserTimeProvider } from "./theme";
import { ErrorBoundary } from "./components/ui";
import { useEdgeResizeCursor } from "./components/ui/useEdgeResizeCursor";
import { showLinkFailure } from "./lib/linkFailure";
import { useTargetOpener } from "./lib/targets";
import { useExternalLinks } from "./lib/useExternalLinks";
import { useRegionLocale } from "./kit/lib/region";
import { say } from "./kit/lib/words";

// Not in the window as it usually is, so loaded when they are asked for.
const TasksPart = lazy(() =>
  import("./components/panel/TasksPart").then((m) => ({ default: m.TasksPart })),
);
const UpcomingPart = lazy(() =>
  import("./components/panel/UpcomingPart").then((m) => ({ default: m.UpcomingPart })),
);

/** What this window shows, read again whenever it is asked for something else. */
function usePanel(): Panel {
  const [panel, setPanel] = useState(USUAL_PANEL);
  useEffect(() => {
    let here = true;
    const read = () => {
      getBriefingPanel()
        .then((words) => here && setPanel(readPanel(words) ?? USUAL_PANEL))
        .catch(() => {});
    };
    // Listening first, so that nothing asked for in between is missed.
    const stop = subscribeUntilCleanup(() =>
      onBriefingPanel(read).then((unlisten) => {
        read();
        return unlisten;
      }),
    );
    return () => {
      here = false;
      stop();
    };
  }, []);
  return panel;
}

/** The Focus tab's box, under the rest. What it opens is the main window's to show, so a question or a
 *  project goes there through Rust (`show_in_main_window`): this window may not send events. */
function PopoverBox({ replies, alone }: { replies: PanelReplies; alone: boolean }) {
  const { refresh, briefing } = useBriefing();
  return (
    <FocusBox
      compact
      assistant={briefing?.assistant}
      replies={replies === "focus" ? undefined : replies}
      fill={alone}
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
    showLinkFailure(typeof e === "string" ? e : say("PM couldn't open that.")),
  );
}

/** The pieces above the box. The briefing by itself has a scroller of its own, with its time under it;
 *  several share one. */
function Pieces({ parts }: Pick<Panel, "parts">) {
  const several = parts.has("tasks") || parts.has("upcoming");
  return (
    <div
      className={`min-h-0 flex-1 px-3 py-2 ${several ? "flex flex-col gap-4 overflow-y-auto [&>*]:shrink-0" : "overflow-hidden"}`}
    >
      {parts.has("briefing") && (
        // The body only — the drag strip above stays outside, so a throw in the briefing can never take
        // this frameless window's only way to be moved or closed.
        <ErrorBoundary what={say("The briefing")}>
          {/* Alone it fills the window. With more under it, the plain box around it has no height of its
              own to fill, so it is as tall as its words and the rest follows straight after. */}
          <div className={several ? "" : "h-full"}>
            <Briefing variant="panel" fill />
          </div>
        </ErrorBoundary>
      )}
      {parts.has("tasks") && (
        <ErrorBoundary what={say("Today's tasks")}>
          <Suspense fallback={null}>
            <TasksPart />
          </Suspense>
        </ErrorBoundary>
      )}
      {parts.has("upcoming") && (
        <ErrorBoundary what={say("Upcoming")}>
          <Suspense fallback={null}>
            <UpcomingPart onOpenMod={(view) => void showInMainWindow({ view }).catch(() => {})} />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}

export function PopoverRoot() {
  // Every time and number under here is written anew when the region format changes.
  useRegionLocale();
  const panel = usePanel();
  const { parts } = panel;
  const alone = parts.has("assistant") && parts.size === 1;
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
                title with only the briefing in it matches the in-app floating panel's word-for-word
                — same content, same name, wherever it's shown. */}
            <div
              data-tauri-drag-region
              className="flex shrink-0 cursor-grab items-center justify-between gap-2 border-b border-border px-3 py-1.5 active:cursor-grabbing"
            >
              <span data-tauri-drag-region className="font-head text-sm font-semibold text-ink">
                {panelTitle(panel)}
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
                  title={say("Bring the Personal Manager window to the front")}
                  className="rounded-[var(--radius-sm)] px-1.5 text-xs text-ink4 hover:bg-surface hover:text-ink"
                >
                  {say("Open PM")}
                </button>
                {/* Closing hides the window AND switches the setting off, so it doesn't come back on
                    the next launch claiming to be on top. Rust owns both halves: this root can't hide
                    its own window (no capability) and the main window can't see this click. */}
                <button
                  type="button"
                  onClick={() => void closeBriefingWindow().catch(() => {})}
                  title={say("Close this window")}
                  aria-label={say("Close this window")}
                  className="rounded-[var(--radius-sm)] px-1.5 text-xs text-ink4 hover:bg-surface hover:text-ink"
                >
                  <span aria-hidden="true">✕</span>
                </button>
              </div>
            </div>
            <VaultChangeFailedStrip canRestart={false} />
            <UnderVaultChangeCover className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {!alone && <Pieces parts={parts} />}
              {/* Always in reach, however long what is above it is. While it asks for a yes it
                  takes what room that needs, so the two answers are on screen at the window's smallest
                  too, and the rest gives way until one is pressed. */}
              {parts.has("assistant") && (
                <div
                  className={`overflow-y-auto px-3 py-2 ${alone ? "min-h-0 flex-1" : "max-h-full shrink-0 border-t border-border"}`}
                >
                  <ErrorBoundary what={say("The Focus box")}>
                    <PopoverBox replies={panel.replies} alone={alone} />
                  </ErrorBoundary>
                </div>
              )}
            </UnderVaultChangeCover>
          </div>
          {/* This window's commands are held during a change of the vault too (lib/ipc), so it says so. */}
          <VaultChangeCover canQuit={false} />
        </BriefingProvider>
      </UserTimeProvider>
    </ThemeProvider>
  );
}
