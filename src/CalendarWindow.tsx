// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The whole UI of the pop-out Calendar window (the `calendar` webview, popout.rs, #1039). Bobby: "i
// want to have a window which can just display the calendar tab, and the full function / features
// etc. just pop out so i can it side by side with whatever im doing on the main scrren."
//
// The full Calendar tab, and only that. It is NOT `<App/>`: a second App would repeat the whole boot
// (the vault gates, the connector polls, the briefing scheduler's checks, the resume effects) in a
// window showing one tab. `main.tsx` branches on `?window=calendar` and mounts this instead.
//
// What it keeps from App, because the Calendar relies on it:
//   - Its own gate for what is so when it opens; PM locking itself later covers it as the main window
//     (AppLockCover in main.tsx). It shows nothing while PM is locked, the vault is waiting for its passphrase or
//     another profile holds a shared vault (the curtain), and it follows the curtain while open. The
//     backend also refuses to open it while locked (`popout::open`).
//   - The stored preferences (`storedPrefs`): hidden calendars and Runway windows live in the
//     encrypted store, and writes before hydration are dropped. `followStoredPrefs` keeps this window
//     and the main one from writing each other's changes away.
//   - The link interceptor and the sideways-scroll normaliser, which App installs for the whole app.
//
// Links that lead elsewhere in PM (a project, a mod's tab) go to the main window and bring it forward
// (`show_in_main_window`).

import { useCallback, useEffect, useState } from "react";
import { CalendarView } from "./components/calendar/CalendarView";
import { VaultChangeFailedStrip } from "./components/VaultChange";
import { Button } from "./components/ui";
import {
  appLockStatus,
  onVaultAcquired,
  onVaultCurtain,
  showInMainWindow,
  vaultLockStatus,
  vaultStatus,
} from "./lib/ipc";
import { whenAppOpens } from "./lib/appLock";
import { forgetAllDrafts } from "./lib/meetingDrafts";
import { followStoredPrefs, hydrateStoredPrefs } from "./lib/storedPrefs";
import { subscribeUntilCleanup } from "./lib/subscribe";
import { useCalendarChangeCheck } from "./lib/useCalendarChangeCheck";
import { useExternalLinks } from "./lib/useExternalLinks";
import { installAxisScrollNormalizer } from "./lib/scrollAxis";
import { useRegionLocale } from "./kit/lib/region";
import { say } from "./kit/lib/words";

type Gate = "checking" | "open" | "locked" | "curtain";

export default function CalendarWindow() {
  // Every time and number under here is written anew when the region format changes.
  useRegionLocale();
  useExternalLinks();
  useEffect(() => installAxisScrollNormalizer(), []);
  useEffect(() => followStoredPrefs(), []);

  const [gate, setGate] = useState<Gate>("checking");
  const check = useCallback(async () => {
    try {
      const [lock, vault, writer] = await Promise.all([
        appLockStatus(),
        vaultStatus(),
        vaultLockStatus().catch(() => null),
      ]);
      if (writer && !writer.active) return setGate("curtain");
      if (lock.locked || vault.needs_unlock || vault.fault) return setGate("locked");
      await hydrateStoredPrefs();
      setGate("open");
    } catch {
      // The store isn't open, which is a lock as far as this window can tell.
      setGate("locked");
    }
  }, []);

  useEffect(() => {
    void check();
    const offs = [
      // Another profile took the shared vault: the store closed under this window too.
      subscribeUntilCleanup(() => onVaultCurtain(() => setGate("curtain"))),
      subscribeUntilCleanup(() => onVaultAcquired(() => void check())),
      whenAppOpens(() => void check()),
    ];
    return () => offs.forEach((off) => off());
  }, [check]);

  // The Google change check (~10 s here), for this window itself: the main window's runs only while main is
  // on screen, and with it hidden in the tray this window may be the only one. Not behind the lock
  // gate, where there is no store to read and nothing to refresh.
  useCalendarChangeCheck(gate === "open", true);

  // This window keeps its own copy of what a "who did you meet?" card was given and not yet saved
  // (names and a note): it goes whenever the store is closed behind a gate, as in the main window.
  useEffect(() => {
    if (gate !== "open") forgetAllDrafts();
  }, [gate]);

  if (gate === "open")
    return (
      <main className="flex h-full min-h-0 flex-1 flex-col">
        <VaultChangeFailedStrip canRestart={false} />
        <CalendarView
          // No sidebar here, so the calendar list rides in the header as "Calendars n/m".
          rosterInHeader
          onOpenProject={(project) => void showInMainWindow({ view: "project", project })}
          onOpenMod={(view) => void showInMainWindow({ view })}
          // A name on the "Log who you met" card: the People tab is the main window's, so ask it.
          onOpenPerson={(person) => void showInMainWindow({ view: "people", person })}
        />
      </main>
    );
  if (gate === "checking") return null;
  return (
    <div className="flex h-full items-center justify-center px-6">
      <div className="max-w-sm text-center">
        <p className="text-sm text-ink2">
          {gate === "curtain"
            ? say(
                "Another account on this computer is using your vault, so the calendar is hidden.",
              )
            : say("PM is locked, so the calendar is hidden.")}
        </p>
        <p className="mt-1 text-xs text-ink3">
          {gate === "curtain"
            ? say("It comes back here when PM has the vault again.")
            : say(
                "Unlock PM in its main window (Open PM, at the top of this window), then try again.",
              )}
        </p>
        {gate === "locked" && (
          <Button variant="secondary" size="sm" onClick={() => void check()} className="mt-3">
            {say("Try again")}
          </Button>
        )}
      </div>
    </div>
  );
}
