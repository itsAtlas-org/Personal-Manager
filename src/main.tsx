// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { ThemeProvider, UserTimeProvider } from "./theme";
import { CapabilityProvider } from "./lib/capabilities";
import { ModRowsProvider } from "./lib/modRowsProvider";
import { modPageHooks } from "./lib/modSurface";
import { ModPageHooksContext } from "./components/mods/modPageHooks";
import { ContextMenuHost, ErrorBoundary, TitleBar } from "./components/ui";
import { UnsavedQuestion } from "./components/docEditor/UnsavedQuestion";
import { LinkNotice } from "./components/LinkNotice";
import { DictationHost } from "./components/DictationHost";
import { AppLockCover } from "./components/AppLockCover";
import { PowerSign } from "./components/PowerSign";
import { RecordingSign } from "./components/meetings/RecordingSign";
import { UnderVaultChangeCover, VaultChangeCover } from "./components/VaultChange";
import { watchAppLock } from "./lib/appLock";
import { recordWindowReady, showMainWindow } from "./lib/ipc";
import { watchThisWindow } from "./lib/ownRecord";
import { pointerFeedback } from "./kit/lib/pointerFeedback";
import { keepTerminalsTable } from "./lib/calendarPrefs";
import { watchPowerSaving } from "./lib/powerSaving";
import { watchRegionFormat } from "./lib/regionFormat";
import { watchVaultChange } from "./lib/vaultChangeWatch";
import { PopoverRoot } from "./PopoverRoot";
import { PillRoot } from "./PillRoot";
import { MoodRoot } from "./MoodRoot";
import "./theme/fonts";
import "./index.css";
import { say } from "./kit/lib/words";

// The always-on-top briefing window loads this same index.html with `?window=briefing`, so this is
// the fork between "the app" and "the one-card panel". `App` is lazy so Rollup splits it into its own
// chunk and the panel never downloads the main bundle just to show a paragraph of text.
//
// The pop-out Calendar (`?window=calendar`, popout.rs) mounts the Calendar tab on its own instead of
// App, with the same providers and title bar. Each is its own chunk, so neither window downloads the
// other's.
//
// The pill that floats while PM records a meeting (`?window=pill`, pill.rs) has a page of its own too, and
// a clear background: its window is round.
const windowKind = new URLSearchParams(window.location.search).get("window");
const isBriefingWindow = windowKind === "briefing";
const isCalendarWindow = windowKind === "calendar";
const isPillWindow = windowKind === "pill";
// And so has the daily question how the day was (`?window=mood`, mood_reminder.rs).
const isMoodWindow = windowKind === "mood";
if (isPillWindow) document.documentElement.dataset.window = "pill";
const App = lazy(() => {
  if (isCalendarWindow) return import("./CalendarWindow");
  return import("./App").then((app) => {
    requestAnimationFrame(() => void recordWindowReady().catch(() => {}));
    return app;
  });
});

// First of all that listens for keys: while PM is locked it keeps them from the rest.
watchAppLock();
// Before anything below sends a command: a window that loads while PM is changing the vault waits for it.
watchVaultChange();
watchThisWindow(windowKind === null ? "start" : `${windowKind}-window`);
watchRegionFormat();
watchPowerSaving();
pointerFeedback(window);
keepTerminalsTable();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {/* PM's right-click menu, in every window: the browser's own page menu (Back, Reload) would
        reset the app. */}
    <ContextMenuHost />
    {/* What PM says when a link it handed to the OS didn't open (lib/linkFailure.ts), in every
        window and on every one of App's screens. */}
    <LinkNotice />
    {/* The microphone on PM's text boxes, while the Voice mod runs. */}
    <DictationHost />
    {isBriefingWindow ? (
      <PopoverRoot />
    ) : isPillWindow ? (
      <PillRoot />
    ) : isMoodWindow ? (
      <MoodRoot />
    ) : (
      <ThemeProvider>
        {/* The main window keeps the stored time zone following this computer (Auto); the pop-out
            Calendar only reads it and shows the zone notice. */}
        <UserTimeProvider surface={isCalendarWindow ? "calendar" : "main"}>
          <CapabilityProvider>
            {/* Custom window chrome sits above everything (incl. App's loading/onboarding screens)
                so the frameless window can always be dragged/closed. */}
            <div className="pm-shell flex h-full flex-col">
              {/* Documents are only edited in the main window: "Discard changes?", also for a quit. */}
              {!isCalendarWindow && <UnsavedQuestion />}
              <TitleBar
                subtitle={isCalendarWindow ? say("Calendar") : undefined}
                // The pop-out may be the only window on screen (main hidden in the tray, minimised,
                // or covered): a way back, there on every screen of it. It only brings main
                // forward: it doesn't switch main's tab, and the pop-out stays beside it.
                onOpenMain={
                  isCalendarWindow ? () => void showMainWindow().catch(() => {}) : undefined
                }
              >
                <RecordingSign />
                <span data-under-app-lock className="contents">
                  <PowerSign />
                </span>
              </TitleBar>
              <UnderVaultChangeCover className="min-h-0 flex-1" data-under-app-lock="">
                {/* INSIDE the providers (the fallback's Button reads useTheme, which throws without
                    one) and OUTSIDE Suspense, so a failed `./App` chunk load is caught too — today
                    that is a permanently blank, unclosable frameless window. TitleBar stays outside
                    by construction, so the window can always be dragged and closed. This also
                    covers App's pre-view screens and its overlays, which the boundary inside App
                    never sees. */}
                <ErrorBoundary
                  what={isCalendarWindow ? say("The calendar") : say("Personal Manager")}
                >
                  <Suspense fallback={null}>
                    {/* The installed mods, read once for the sidebar, Ctrl K and the mod tabs.
                        Main window only: every Mods command refuses the pop-out Calendar, which
                        draws no mod tabs. */}
                    {isCalendarWindow ? (
                      <App />
                    ) : (
                      <ModRowsProvider>
                        {/* What a mod's `notify` and `secrets.set` draw (lib/modSurface). */}
                        <ModPageHooksContext.Provider value={modPageHooks}>
                          <App />
                        </ModPageHooksContext.Provider>
                      </ModRowsProvider>
                    )}
                  </Suspense>
                </ErrorBoundary>
              </UnderVaultChangeCover>
            </div>
            <VaultChangeCover canQuit={!isCalendarWindow} />
            <AppLockCover />
          </CapabilityProvider>
        </UserTimeProvider>
      </ThemeProvider>
    )}
  </React.StrictMode>,
);
