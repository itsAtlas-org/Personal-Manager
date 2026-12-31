// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The vault curtain (spec §5): shown when another OS profile is the active writer of a
// shared vault, so this instance's store is closed and it must not write. "Continue here"
// cooperatively asks the other profile to hand over (the backend takes the baton once it
// releases, then lifts this curtain via the acquired event). A crashed holder (stale
// heartbeat) can be force-taken, but only behind the spec's explicit warning.
//
// What it says changes by itself (App polls), often while somebody is waiting for just that, so the words
// are a live region and the keyboard is never left on a button that has gone.

import { useEffect, useRef, useState } from "react";
import { continueHere, forceTakeVault, stopWaitingForVault } from "../lib/ipc";
import type { VaultLockStatus } from "../lib/types";
import { UnsavedKept } from "./docEditor/UnsavedQuestion";
import { GateScreen } from "./GateScreen";
import { Button, Callout } from "./ui";
import { say, sayQuoted } from "../kit/lib/words";

/** A check takes 25 seconds or so (`CONFIRM_SECS` in vault/lock.rs). One that takes longer isn't getting
 *  anywhere, and pressing the button says why. */
export const CHECKED_LONG_ENOUGH_MS = 35_000;

/** What there is to press. */
type Action = "none" | "continue" | "take" | "stop";

export function VaultCurtain({
  status,
  reason,
  onChange,
}: {
  status: VaultLockStatus;
  reason: "other-active" | "handed-off";
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedLongEnough, setCheckedLongEnough] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLDivElement>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      onChange(); // re-query status; the acquired event lifts the curtain on success
    }
  }

  useEffect(() => {
    if (!status.checking) return;
    const timer = setTimeout(() => setCheckedLongEnough(true), CHECKED_LONG_ENOUGH_MS);
    return () => {
      clearTimeout(timer);
      setCheckedLongEnough(false);
    };
  }, [status.checking]);

  // The newest reason wins: what the button came back with, until PM has found out something since.
  const [known, setKnown] = useState(status.problem);
  if (known !== status.problem) {
    setKnown(status.problem);
    setError(null);
  }
  const problem = error ?? status.problem;

  const action: Action = status.half_changed
    ? // It isn't handed over until that account's PM has finished, so there is nothing to ask for. But who
      // has asked can think better of it: the vault would come here as soon as it is whole.
      status.requesting
      ? "stop"
      : "none"
    : status.checking
      ? checkedLongEnough
        ? "continue"
        : "none"
      : status.stale
        ? "take"
        : status.requesting
          ? "stop"
          : "continue";

  // The button that was pressed has gone, or the page behind the curtain has, and the keyboard with it.
  useEffect(() => {
    if (busy || (document.activeElement && document.activeElement !== document.body)) return;
    (button.current?.querySelector("button") ?? heading.current)?.focus();
  }, [action, busy]);

  const where = status.other_profile ? sayQuoted(status.other_profile) : say("another profile");
  const free = !status.contended && !status.checking;

  return (
    <GateScreen
      icon={
        <>
          {/* Two-windows glyph — no icon dependency. */}
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect
              x="3"
              y="5"
              width="13"
              height="10"
              rx="2"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path
              d="M8 19h10a2 2 0 0 0 2-2V9"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </>
      }
    >
      <div role="status" className="flex max-w-sm flex-col items-center">
        {/* A div of its own, because one that PM moves focus to has no ring (index.css). */}
        <div ref={heading} tabIndex={-1}>
          <h1 className="pm-h1">
            {status.unseen
              ? say("PM can't see who has the vault")
              : status.checking
                ? say("Checking whether the vault is free")
                : free
                  ? say("The vault isn't open anywhere right now")
                  : reason === "handed-off"
                    ? say("Now active in another profile")
                    : say("PM is open in another profile")}
          </h1>
        </div>
        <p className="mt-1 text-sm text-ink3">
          {status.unseen ? (
            say(
              "The shared folder isn't answering. PM keeps looking. Continue here to try to open it.",
            )
          ) : status.checking ? (
            <>
              {say(
                "PM in {where} had it last and didn't say that it was finished. This can take half a minute. If it isn't open there any more, PM opens it here.",
                { where },
              )}
            </>
          ) : free ? (
            say("Your vault is safe. Continue here to open it.")
          ) : (
            <>
              {!status.half_changed && !status.requesting
                ? say(
                    "PM is the active writer in {where}. Your vault is safe — only one profile writes at a time. Continue here to take over.",
                    { where },
                  )
                : say(
                    "PM is the active writer in {where}. Your vault is safe — only one profile writes at a time.",
                    { where },
                  )}
            </>
          )}
        </p>
        {status.half_changed ? (
          <Callout as="p" tone="warning" className="mt-4">
            {say(
              "PM in {where} is part-way through changing this vault. If PM isn't open there, open it: it puts the vault right, and you can continue here after that. If you can't, restart PM here, and it offers to look through the vault itself.",
              { where },
            )}
          </Callout>
        ) : action === "take" ? (
          <Callout as="p" className="mt-4">
            {say("The other instance may not have saved its last change.")}
          </Callout>
        ) : (
          action === "stop" && (
            // An older PM that got the vault back can't open it, and never lets go of it by itself.
            <p className="mt-4 text-sm text-ink3">
              {say(
                "Waiting for the other profile to hand over… If it doesn't within a minute or so, close PM there. An older version of PM has to be updated first.",
              )}
            </p>
          )
        )}
      </div>

      <UnsavedKept />

      <div ref={button} className="empty:hidden">
        {action === "take" ? (
          <Button variant="primary" disabled={busy} onClick={() => run(forceTakeVault)}>
            {busy ? say("Taking over…") : say("Take over here")}
          </Button>
        ) : action === "stop" ? (
          <Button variant="secondary" disabled={busy} onClick={() => run(stopWaitingForVault)}>
            {say("Stop waiting")}
          </Button>
        ) : (
          action === "continue" && (
            <Button variant="primary" disabled={busy} onClick={() => run(continueHere)}>
              {busy ? say("Working…") : say("Continue here")}
            </Button>
          )
        )}
      </div>

      {problem && (
        <Callout as="p" className="max-w-sm break-words">
          {problem}
        </Callout>
      )}
    </GateScreen>
  );
}
