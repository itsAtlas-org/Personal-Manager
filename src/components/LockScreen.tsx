// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The lock screen for the optional biometric app-lock (a soft UI gate — the store
// is already decrypted; this only withholds the window until the OS verifies the user).
// At the start it prompts once by itself. When PM locked `again` while it runs (AppLockCover), nobody may be
// there, or only the computer's own lock screen: it waits for a press. It lets the user retry, and — only
// when the device can't verify at all — offers an honest escape so a broken/removed sensor can't trap them.

import { useCallback, useEffect, useRef, useState } from "react";
import { openWithoutVerifying, unlockApp } from "../lib/ipc";
import { GateScreen } from "./GateScreen";
import { Button, Callout } from "./ui";
import { say } from "../kit/lib/words";

/** waiting = nobody has been asked; verifying = OS prompt up; canceled = user dismissed/failed (device can verify, just retry);
 *  error = the verifier couldn't run (offer the escape). */
type Phase = "waiting" | "verifying" | "canceled" | "error";

export function LockScreen({
  onUnlocked,
  again = false,
}: {
  onUnlocked: () => void;
  again?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>(again ? "waiting" : "verifying");
  const button = useRef<HTMLButtonElement>(null);
  const [detail, setDetail] = useState<string | null>(null);
  // Stop overlapping prompts from a double-click or StrictMode's double-mounted effect.
  const inFlight = useRef(false);
  // The app passes a new `onUnlocked` function on every render. Read through a ref, it stays out of
  // `attempt`'s dependencies, so the automatic prompt below really runs once. With it in them, every
  // re-render of the app behind this screen (a status poll is enough) prompted again, also after the
  // person had dismissed the prompt.
  const onUnlockedRef = useRef(onUnlocked);
  useEffect(() => {
    onUnlockedRef.current = onUnlocked;
  });

  const attempt = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPhase("verifying");
    setDetail(null);
    try {
      const ok = await unlockApp();
      if (ok) {
        onUnlockedRef.current();
        return;
      }
      setPhase("canceled");
    } catch (e) {
      setPhase("error");
      setDetail(String(e));
    } finally {
      inFlight.current = false;
    }
  }, []);

  // Prompt automatically the first time the lock screen appears.
  useEffect(() => {
    if (again) button.current?.focus({ preventScroll: true });
    else void attempt();
  }, [attempt, again]);

  // The system's own window took focus, and the button was off meanwhile.
  useEffect(() => {
    if (phase === "canceled" || phase === "error") button.current?.focus({ preventScroll: true });
  }, [phase]);

  /** PM itself allows it only where the system has just said that it can't ask. */
  async function openAnyway() {
    try {
      await openWithoutVerifying();
      onUnlockedRef.current();
    } catch (e) {
      setDetail(String(e));
    }
  }

  return (
    <GateScreen
      icon={
        <>
          {/* A simple padlock glyph — no icon dep. */}
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect
              x="4"
              y="10"
              width="16"
              height="10"
              rx="2"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path
              d="M8 10V7a4 4 0 1 1 8 0v3"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </>
      }
    >
      <div>
        <h1 className="pm-h1">{say("PM is locked")}</h1>
        <p className="mt-1 max-w-xs text-sm text-ink3">
          {phase === "waiting"
            ? say("Everything is as you left it.")
            : phase === "verifying"
              ? say("Waiting for you to verify…")
              : phase === "canceled"
                ? say("Verification was cancelled. Try again to continue.")
                : say("Couldn't verify on this device.")}
        </p>
      </div>

      {phase === "error" && detail && (
        <Callout as="p" className="max-w-xs">
          {detail}
        </Callout>
      )}

      <div className="flex flex-col items-center gap-2">
        <Button
          ref={button}
          variant="primary"
          onClick={() => void attempt()}
          disabled={phase === "verifying"}
        >
          {phase === "verifying" ? say("Verifying…") : say("Unlock")}
        </Button>

        {/* Escape hatch only when the device genuinely can't verify — the lock guards the
            window, not your encrypted data, so a broken sensor must not lock you out. */}
        {phase === "error" && (
          <button
            type="button"
            onClick={() => void openAnyway()}
            className="font-ui text-xs text-ink3 underline underline-offset-2 hover:text-ink"
          >
            {say("Open without verifying")}
          </button>
        )}
      </div>
    </GateScreen>
  );
}
