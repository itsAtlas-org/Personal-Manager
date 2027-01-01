// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { getVersion } from "@tauri-apps/api/app";
import { beforeLosingText, editorHoldsText, unsavedText } from "./docEditor/shown";
import { useAlphaReleases } from "./alphaReleases";
import {
  checkAlphaReleases,
  smartAppControlState,
  packageManagedLinux,
  macosVersion,
  showMainWindow,
  suspendModFrames,
} from "./ipc";
import type { SmartAppControlState } from "./types";
import { evaluateAttemptMarker, macosUpdateBlock, type MacosBlock } from "./updateGate";

/**
 * Background auto-update. On launch we silently ask the release feed whether a
 * newer version exists; if so we download it quietly and surface a dismissible
 * banner inviting the user to restart whenever they like. The actual install +
 * relaunch only happens on that explicit click, so an update never interrupts
 * work in progress.
 *
 * Every step is best-effort: offline, dev builds (no signature), or a malformed
 * feed all just leave the app in the "idle" state with no visible error — the
 * check simply runs again next launch.
 *
 * Who switched on "Tell me about alpha releases" (`alphaReleases.ts`) is offered the newest release of
 * all, and everybody else the newest beta. Changing the switch looks again at once, and lets go of what
 * was downloaded before.
 *
 * Linux caveat this hook defends against: Tauri's updater applies an update by replacing the
 * running AppImage in place (found via the `APPIMAGE` env var). A package install (rpm/deb) sets
 * no such variable, but `check()` compares versions only — so a package install is still offered
 * the AppImage update and would silently download the whole thing before `install()` fails. We ask
 * the backend up front whether this is a package install and, if so, skip the download entirely and
 * surface a "reinstall to update" banner pointing at the releases page instead.
 *
 * macOS caveat this hook defends against: an update can need a newer macOS than this Mac has (the
 * release states its minimum in latest.json). macOS won't open such an app, and the updater
 * replaces PM in place, so installing it would leave a PM that doesn't open. We compare first and,
 * when the update needs a newer macOS, download nothing and say which macOS it needs instead.
 *
 * Windows caveat this hook defends against: our installer is an unsigned NSIS setup, so the OS can
 * refuse it — Smart App Control (SAC) enforced, a SmartScreen "Don't run", an antivirus quarantine.
 * The updater plugin applies an update by first running Tauri's `cleanup_before_exit` — every
 * window hidden, the tray icon dropped, the webview's resources cleared, this staged update
 * included — then launching the installer and exiting. A refusal lands one of two ways. If the
 * launch itself fails, `install()` throws (since 2.11; up to 2.10 the plugin exited regardless)
 * into a PM that is still running but stripped. If the installer launched and was stopped
 * afterwards, PM has already exited, and it reopens on the old version with no error. Three guards:
 * (1) we read SAC state up front and, when it's enforcing, warn instead of firing a restart that
 * can't succeed; (2) the `catch` in `restart` brings the main window back before it shows the
 * failure; (3) we record the version we're about to install and, if the app reopens still on the
 * old one, flag it next launch instead of silently re-offering the same update.
 */
export type UpdateStatus =
  | "idle" // no update, still checking, or check failed (silent)
  | "downloading" // a newer version is being fetched in the background
  | "ready" // downloaded and staged; waiting for the user to restart
  | "installing"; // applying the update and relaunching

/** localStorage key: the version we last began an install for (see the loop-marker logic). */
const ATTEMPT_KEY = "pm.update.attemptedVersion";

export interface AppUpdate {
  status: UpdateStatus;
  version: string | null;
  /** 0–1 download progress, or null until content length is known. */
  progress: number | null;
  /** True once the user clicked "Later" — the banner collapses to a slim chip. */
  dismissed: boolean;
  /** True after an in-place install threw — the banner offers a manual download instead.
   *  Reachable on macOS (Gatekeeper can refuse the swapped app) and on Windows when the
   *  installer won't launch. There the plugin has already cleared the staged update, so the
   *  banner can't offer "Try again" in this session. A block after a successful launch exits
   *  PM before anything can throw; the loop marker below covers that case. */
  installFailed: boolean;
  /** Windows Smart App Control state. When "enforced", a restart would be blocked, so the
   *  banner warns and explains how to proceed rather than offering it. */
  sac: SmartAppControlState;
  /** True when a prior install attempt silently didn't apply (the app reopened on the old
   *  version and the feed is re-offering the same update) — the banner warns instead of
   *  looping a download-and-fail. */
  blockedByPriorAttempt: boolean;
  /** True on a Linux package install (rpm/deb), which the in-app updater can't apply in place.
   *  The banner then invites a reinstall from the releases page rather than a restart, and no
   *  AppImage is downloaded. False on Windows, macOS, and the Linux AppImage. */
  packageManaged: boolean;
  /** Set when the offered update needs a newer macOS than this Mac runs. Nothing is downloaded;
   *  the banner says which macOS it needs. Null everywhere else, macOS included when it fits. */
  macosBlock: MacosBlock | null;
  /** The offered version's page, for the manual-download fallback. */
  releasesUrl: string;
  restart: () => void;
  dismiss: () => void;
}

const RELEASES_URL = "https://github.com/itsAtlas-org/Personal-Manager/releases";

/** The page with the files of the version that is offered: the way to get it by hand, and on a Linux
 *  package the only one. "latest" never leads to an alpha. */
const releasePage = (version: string | null) =>
  version ? `${RELEASES_URL}/tag/v${encodeURIComponent(version)}` : `${RELEASES_URL}/latest`;

export function useUpdater(): AppUpdate {
  const [status, setStatus] = useState<UpdateStatus>("idle");
  const [version, setVersion] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [installFailed, setInstallFailed] = useState(false);
  const [sac, setSac] = useState<SmartAppControlState>("unknown");
  const [blockedByPriorAttempt, setBlockedByPriorAttempt] = useState(false);
  const [packageManaged, setPackageManaged] = useState(false);
  const [macosBlock, setMacosBlock] = useState<MacosBlock | null>(null);

  const alphas = useAlphaReleases();
  /** The update is on disk, and PM only has to start again. */
  const installed = useRef(false);
  /** It is being put on disk: nothing may take it away now. */
  const applying = useRef(false);

  useEffect(() => {
    if (applying.current || installed.current) return;
    let cancelled = false;
    let found: Update | null = null;
    /** Let go of an update that isn't offered any more, and of its file. */
    const close = () => void found?.close().catch(() => {});

    void (async () => {
      // What an earlier look left behind, when the switch for alphas was changed.
      setStatus("idle");
      setVersion(null);
      setProgress(null);
      setUpdate(null);
      setDismissed(false);
      setInstallFailed(false);
      setBlockedByPriorAttempt(false);
      setMacosBlock(null);

      // Smart App Control state is best-effort and independent of whether an update exists.
      try {
        const s = await smartAppControlState();
        if (!cancelled) setSac(s);
      } catch {
        // Leave "unknown" — the UI treats that as "proceed normally".
      }

      // Is this a Linux package install (rpm/deb)? Independent of whether an update exists, and
      // best-effort — default false (behave as a self-updating build) if the query fails.
      let pkg = false;
      try {
        pkg = await packageManagedLinux();
        if (!cancelled) setPackageManaged(pkg);
      } catch {
        // Leave false — treat as self-updating.
      }

      // This Mac's version, to hold back an update that needs a newer macOS. Null off macOS, and
      // best-effort: a failed read leaves null, which proceeds as before this check existed.
      let macos: string | null = null;
      try {
        macos = await macosVersion();
      } catch {
        // Leave null.
      }

      let running = "";
      try {
        running = await getVersion();
      } catch {
        // Non-Tauri context or API error — the marker logic tolerates an empty running version.
      }

      try {
        if (alphas) {
          const newest = await checkAlphaReleases();
          found = newest && new Update(newest);
        } else {
          found = await check();
        }
      } catch {
        // Dev build, offline, or unreachable feed — stay quiet, retry next launch.
        return;
      }

      if (cancelled) return close();

      // Reconcile the "previous attempt" marker: did the last restart actually apply?
      try {
        const attempted = localStorage.getItem(ATTEMPT_KEY);
        const decision = evaluateAttemptMarker({
          attempted,
          running,
          offered: found?.version ?? null,
        });
        if (decision.clearMarker) localStorage.removeItem(ATTEMPT_KEY);
        if (decision.blocked) setBlockedByPriorAttempt(true);
      } catch {
        // localStorage unavailable — skip the loop guard, everything else still works.
      }

      if (!found) return;

      setVersion(found.version);

      // The update needs a newer macOS than this Mac has: macOS wouldn't open it, and installing it
      // replaces the PM that works. Download nothing; the banner says which macOS it needs.
      const block = macosUpdateBlock(found.rawJson, macos);
      if (block) {
        setMacosBlock(block);
        setStatus("ready");
        return;
      }

      // A Linux package install can't be updated in place by the plugin — don't download the
      // AppImage (it would only fail to apply). Surface a "reinstall to update" banner instead.
      if (pkg) {
        setStatus("ready");
        return;
      }

      setUpdate(found);
      setStatus("downloading");

      try {
        let downloaded = 0;
        let total = 0;
        await found.download((event) => {
          if (event.event === "Started") {
            total = event.data.contentLength ?? 0;
          } else if (event.event === "Progress") {
            downloaded += event.data.chunkLength;
            setProgress(total > 0 ? downloaded / total : null);
          }
        });
        // Closed while it was still coming in: its file has only got its number now.
        if (cancelled) return close();
        setProgress(1);
        setStatus("ready");
      } catch {
        // Download failed mid-flight — drop back to idle, try again next launch.
        if (!cancelled) {
          setStatus("idle");
          setUpdate(null);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (!applying.current) close();
    };
  }, [alphas]);

  const restart = useCallback(() => {
    if (!update) return;
    /** The text the person has agreed to lose, if there was any. */
    let agreed: string | null = null;
    /** Go on with `next`, asking about text first unless it is what they have already let go. The page
     *  can be typed in all the while this works, so each step that can end PM asks again. Not by the
     *  quit: nothing can hold a restart, or the installer Windows starts, by the time the backend hears
     *  of it (src-tauri/src/unsaved.rs). */
    const unlessTyped = (next: () => Promise<void>) => {
      if (!editorHoldsText() || unsavedText() === agreed) return void next();
      // Going back leaves the banner as it was, to be pressed again.
      setStatus("ready");
      beforeLosingText("restart", () => {
        agreed = unsavedText();
        void next();
      });
    };

    const failed = async () => {
      // The in-place update threw: macOS (Gatekeeper can refuse the swapped bundle), or
      // Windows when the installer wouldn't launch. On Windows the plugin has ALREADY run
      // Tauri's cleanup_before_exit by now, so every window is hidden. Show the main window
      // FIRST or the banner below renders where nobody can see it, and with the tray gone
      // there would be no way back to it. A failure to show must not mask the install
      // failure, so it is swallowed.
      try {
        await showMainWindow();
      } catch {
        // Still report the failed install below.
      }
      // We got a real signal, so clear the marker and offer a manual download.
      try {
        localStorage.removeItem(ATTEMPT_KEY);
      } catch {
        // ignore
      }
      applying.current = false;
      setStatus("ready");
      setInstallFailed(true);
    };

    // The steps, in order.
    const prepare = async () => {
      // The user may have toggled Smart App Control since launch — re-check at click time.
      let current = sac;
      try {
        current = await smartAppControlState();
        setSac(current);
      } catch {
        // Keep the last-known state.
      }
      if (current === "enforced") {
        // Do NOT call install(): the unsigned installer can't run under SAC enforcement, and
        // the plugin strips PM (every window hidden, the tray gone) before it launches it. At
        // best that ends in `failed`, at worst in PM closing with no signal and no update.
        // Leave the app running untouched; the banner explains that SAC must be turned off.
        return;
      }

      setStatus("installing");
      setInstallFailed(false);
      // The restart ends every running mod's frame with the app: let each save first (never past
      // PM's own deadline; this never rejects). On Windows install() itself launches the
      // installer and ends the process, so it has to come before.
      await suspendModFrames("quit");
      unlessTyped(install);
    };

    const install = async () => {
      setStatus("installing");
      // Record the version we're about to install so that, if the app reopens still on the
      // old version (the installer launched, so the plugin exited, and then it didn't apply —
      // nothing install() can report), the next launch warns instead of silently re-offering
      // the same update.
      if (update.version) {
        try {
          localStorage.setItem(ATTEMPT_KEY, update.version);
        } catch {
          // Non-fatal — the SAC pre-check is the primary guard.
        }
      }
      applying.current = true;
      try {
        await update.install();
      } catch {
        await failed();
        return;
      }
      applying.current = false;
      installed.current = true;
      unlessTyped(startAgain);
    };

    const startAgain = async () => {
      setStatus("installing");
      setInstallFailed(false);
      try {
        await relaunch();
      } catch {
        await failed();
      }
    };

    unlessTyped(installed.current ? startAgain : prepare);
  }, [update, sac]);

  const dismiss = useCallback(() => {
    // Keep the staged update fully reachable; collapse the banner to a slim "restart"
    // chip rather than hiding it (status "idle" would lose it until the next launch).
    setDismissed(true);
  }, []);

  return {
    status,
    version,
    progress,
    dismissed,
    installFailed,
    sac,
    blockedByPriorAttempt,
    packageManaged,
    macosBlock,
    releasesUrl: releasePage(version),
    restart,
    dismiss,
  };
}
