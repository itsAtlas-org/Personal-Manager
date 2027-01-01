// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Custom window chrome (PR3). Native decorations are off (tauri.conf.json `decorations: false`), so
// this bar provides window dragging (data-tauri-drag-region), double-click-to-maximize, and the
// minimize / maximize / close controls. Controls follow OS convention: macOS = traffic-light dots on
// the left, in macOS's red, yellow and green; Windows/Linux = caption buttons on the right. Per-System
// styling rides the active theme. Mounted ABOVE <App/> in main.tsx so it is present on every screen
// (incl. the loading + onboarding states) — a frameless window needs a way to drag/close throughout.
//
// Known limitations (flagged for OS testing): Windows 11 Snap Layouts (the maximize-button fly-out)
// is unavailable with custom decorations without native Rust work; on macOS this draws custom dots
// rather than the native traffic lights (so no native rounded corners/shadow). Switching macOS to
// the native titleBarStyle:"Overlay" path is a documented follow-up.

import { useEffect, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { useAppCovered } from "../../lib/appLock";
import { useOfferedHelpMode } from "../../lib/helpMode";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import { isKeyForADialog } from "../../lib/useDialogLayer";
import { Button } from "./Button";
import { cn } from "./cn";
import { Tooltip } from "./Tooltip";
import { useEdgeResizeCursor } from "./useEdgeResizeCursor";
import { say } from "../../kit/lib/words";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);

/** The running build, e.g. "3.88.0-alpha". Read once — it cannot change while the app is open.
 *  Rendered beside the stage word so "which version am I on?" is answerable without opening
 *  Settings, which is the whole reason the sidebar's duplicate badge could go. */
function useAppVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);
  return version;
}

/** The version with any `-alpha`/`-beta` suffix removed: the stage is already spelled out beside
 *  it, and "3.88.0-alpha alpha" reads as a mistake. */
function baseVersion(v: string): string {
  const dash = v.indexOf("-");
  return dash === -1 ? v : v.slice(0, dash);
}

/** "PM alpha 3.x", and after it what this window shows when it isn't the main one ("Calendar"). */
function SystemLabel({ subtitle }: { subtitle?: string }) {
  const version = useAppVersion();
  const num = version ? baseVersion(version) : null;
  return (
    <span className="pointer-events-none">
      <span className="font-head text-sm font-semibold text-ink">PM</span>{" "}
      <span className="font-num text-xs text-ink3">
        {say("alpha{x}", { x: num ? ` ${num}` : "" })}
      </span>
      {subtitle && <span className="font-head text-sm text-ink2"> · {subtitle}</span>}
    </span>
  );
}

/** What each dot draws when the pointer is over the three, as macOS does: ×, − and +. */
const MAC_GLYPH = {
  close: "M1.5 1.5l5 5M6.5 1.5l-5 5",
  minimize: "M1 4h6",
  zoom: "M4 1v6M1 4h6",
} as const;

function MacDot({
  kind,
  label,
  onClick,
}: {
  kind: "close" | "minimize" | "zoom";
  label: string;
  onClick: () => void;
}) {
  // The visible dot stays 12px, but the button is a 24px hit target (WCAG 2.5.8) with the dot
  // centred inside. 24px targets can't sit at the old ~20px centres without overlapping, so the
  // three dots read a touch more spread than before — a macOS-only change flagged for OS testing.
  //
  // macOS's own red, yellow and green (they were all grey, so nothing said which was close), and a
  // tooltip naming each. The tooltip is PM's own, below the dot: the bar is the top of the window, so
  // one above would be off-screen.
  return (
    <Tooltip label={label} placement="below">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="flex h-6 w-6 items-center justify-center"
      >
        <span
          className="flex h-3 w-3 items-center justify-center rounded-full"
          style={{ background: `var(--mac-${kind})` }}
        >
          <svg
            width="8"
            height="8"
            viewBox="0 0 8 8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            aria-hidden
            className="text-black/55 opacity-0 transition-opacity group-hover/dots:opacity-100 motion-reduce:transition-none"
          >
            <path d={MAC_GLYPH[kind]} />
          </svg>
        </span>
      </button>
    </Tooltip>
  );
}

function CaptionButton({
  label,
  onClick,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "flex w-11 items-center justify-center text-sm text-ink3 transition-colors hover:text-ink",
        // The percentage is `tone.ts`'s `TONE_MIX.fillHover`, spelled out so Tailwind can see it: at
        // a deeper tint the red ✕ fell under 3:1 in light (contrast.test.ts measures it).
        danger
          ? "hover:bg-[color-mix(in_oklab,var(--st-due)_18%,transparent)] hover:text-st-due"
          : "hover:bg-surface",
      )}
    >
      {children}
    </button>
  );
}

/** Turns help mode on and off, from anywhere: before the window's own buttons on every system. */
function HelpButton() {
  const help = useOfferedHelpMode();
  const covered = useAppCovered();
  // Nothing to explain on the lock screen.
  if (!help || covered) return null;
  return (
    <Tooltip
      label={
        help.enabled
          ? say("Turn help mode off")
          : say("Hover a highlighted area to see what it does")
      }
      placement="below"
    >
      <button
        type="button"
        aria-label={say("Help mode")}
        aria-pressed={help.enabled}
        onClick={() => help.setEnabled(!help.enabled)}
        className={cn(
          "flex w-11 items-center justify-center transition-colors",
          help.enabled ? "bg-accent text-accent-ink" : "text-ink3 hover:bg-surface hover:text-ink",
        )}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <circle cx="7" cy="7" r="6" />
          <path d="M5.4 5.5a1.6 1.6 0 1 1 2.3 1.4c-.5.3-.7.6-.7 1.2M7 10v.01" />
        </svg>
      </button>
    </Tooltip>
  );
}

/** Corner brackets: pointing outward = enter fullscreen; inward = exit. */
function FullscreenIcon({ active }: { active: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      aria-hidden
    >
      {active ? (
        <path d="M4 1v3H1 M8 1v3h3 M4 11V8H1 M8 11V8h3" />
      ) : (
        <path d="M1 4V1h3 M11 4V1H8 M1 8v3h3 M11 8v3H8" />
      )}
    </svg>
  );
}

/**
 * @param subtitle   what this window shows when it isn't the main one ("Calendar").
 * @param onOpenMain when given, an "Open PM" button after the label, for a window that can be the
 *   only one on screen (the pop-out Calendar, with PM's main window hidden in the tray or minimised).
 *   Here, not in that window's own header, because the bar sits outside the error boundary and above
 *   every screen the window can show (the calendar, the checking blank, the locked and curtain
 *   screens, a crash fallback), so one control is there on all of them; and at the left, away from the
 *   caption buttons and the top-right corner, where a hand goes for Refresh.
 * @param children   what has to be seen on every screen, after those two: that PM is recording.
 */
export function TitleBar({
  subtitle,
  onOpenMain,
  children,
}: { subtitle?: string; onOpenMain?: () => void; children?: ReactNode } = {}) {
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // Mounted here because TitleBar sits above <App/> in main.tsx, so it is present on every screen
  // (loading and onboarding included) — the window is resizable throughout, so the cursor must be too.
  useEdgeResizeCursor();

  useEffect(() => {
    const win = getCurrentWindow();
    // There is no fullscreen-changed event, and toggling fullscreen also fires a
    // resize, so re-read both window states from the one onResized handler.
    const sync = () => {
      win
        .isMaximized()
        .then(setMaximized)
        .catch(() => {});
      win
        .isFullscreen()
        .then(setFullscreen)
        .catch(() => {});
    };
    sync();
    const offResize = subscribeUntilCleanup(() => win.onResized(sync));

    // F11 toggles fullscreen; Esc leaves it — a frameless fullscreen must never trap
    // the user. Read the live state (not the closed-over value) before toggling.
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return; // holding a key shouldn't interleave async fullscreen toggles
      // Let an open dialog own Escape — Modal has its own window listener, so don't also
      // exit fullscreen on the same keystroke (or yank the user out from under a busy
      // ConfirmDialog they can't dismiss). The calendar's quick create owns only a key
      // pressed inside it, and stays open while a title is typed: beside it, Esc still
      // leaves fullscreen.
      if (e.key === "Escape" && isKeyForADialog(e.target)) return;
      if (e.key === "F11") {
        e.preventDefault();
        getCurrentWindow()
          .isFullscreen()
          .then((fs) => getCurrentWindow().setFullscreen(!fs))
          .catch(() => {});
      } else if (e.key === "Escape") {
        getCurrentWindow()
          .isFullscreen()
          .then((fs) => {
            if (fs) void getCurrentWindow().setFullscreen(false);
          })
          .catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      offResize();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const minimize = () =>
    void getCurrentWindow()
      .minimize()
      .catch(() => {});
  const toggleMaximize = () =>
    void getCurrentWindow()
      .toggleMaximize()
      .catch(() => {});
  const toggleFullscreen = () =>
    void getCurrentWindow()
      .isFullscreen()
      .then((fs) => getCurrentWindow().setFullscreen(!fs))
      .catch(() => {});
  const close = () =>
    void getCurrentWindow()
      .close()
      .catch(() => {});

  return (
    <header
      data-tauri-drag-region
      className="pm-titlebar flex h-9 shrink-0 select-none items-stretch justify-between bg-panel"
    >
      <div data-tauri-drag-region className="flex items-center gap-2 px-3">
        {IS_MAC && (
          <div className="group/dots flex items-center">
            {/* macOS order: close, minimize, zoom (left→right) */}
            <MacDot kind="close" label={say("Close")} onClick={close} />
            <MacDot kind="minimize" label={say("Minimize")} onClick={minimize} />
            <MacDot
              kind="zoom"
              label={maximized ? say("Restore") : say("Maximize")}
              onClick={toggleMaximize}
            />
          </div>
        )}
        <SystemLabel subtitle={subtitle} />
        {onOpenMain && (
          // A real button inside the drag region gets its own clicks, as the Mac dots do; it must not
          // carry `data-tauri-drag-region` itself. Its name is its visible text.
          <Tooltip label={say("Bring PM's main window to the front")} placement="below">
            <Button variant="tertiary" size="xs" onClick={onOpenMain}>
              {say("Open PM")}
            </Button>
          </Tooltip>
        )}
        {children}
      </div>

      <div data-tauri-drag-region className="flex-1" />

      <div className={"flex items-stretch"}>
        <HelpButton />
        {/* Fullscreen affordance on every OS (Mac's right side is otherwise empty);
            also bound to F11 / Esc. */}
        <CaptionButton
          label={fullscreen ? say("Exit full screen") : say("Full screen")}
          onClick={toggleFullscreen}
        >
          <FullscreenIcon active={fullscreen} />
        </CaptionButton>
        {!IS_MAC && (
          <>
            {/* Icons are CSS shapes (not glyphs) so minimize/maximize match the close weight
                and size consistently across fonts. */}
            <CaptionButton label={say("Minimize")} onClick={minimize}>
              <span className="block h-px w-3 bg-current" />
            </CaptionButton>
            <CaptionButton
              label={maximized ? say("Restore") : say("Maximize")}
              onClick={toggleMaximize}
            >
              {maximized ? (
                <span className="relative block h-3 w-3">
                  <span className="absolute bottom-0 left-0 block h-2 w-2 border border-current" />
                  <span className="absolute right-0 top-0 block h-2 w-2 border border-current" />
                </span>
              ) : (
                <span className="block h-3 w-3 border border-current" />
              )}
            </CaptionButton>
            <CaptionButton label={say("Close")} onClick={close} danger>
              <span className="text-base leading-none">✕</span>
            </CaptionButton>
          </>
        )}
      </div>
    </header>
  );
}
