// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import { answerBatteryMove, keepLocalOnBattery, setLocalPowerPolicy } from "../lib/ipc";
import {
  anyInCloud,
  askedAbout,
  consentText,
  movingLine,
  powerOf,
  scopeOf,
} from "../lib/powerRoute";
import type { LocalLlmStatus, PowerView } from "../lib/types";
import { Button, Callout, VisuallyHidden } from "./ui";
import { say } from "../kit/lib/words";

/**
 * The one-time On battery question (#432), as an app-wide strip.
 *
 * Asked before the FIRST power reroute of any price, not only a paid one: a free cloud model still
 * takes what you send off this machine. Until it is answered PM stays on the local model, so nothing
 * is billed while the window is hidden to the tray or nobody is at the keyboard.
 *
 * Non-modal and never focused, so a stray Enter in the composer can't answer it and Escape can't
 * fight Settings or the palette over it. There is no ✕ on purpose: every way out is an answer, which
 * is what clears the backend's `consent_needed` — a dismiss would leave the question standing and the
 * strip would simply come back. Derived from App's one status snapshot, so it needs no listener of
 * its own and is already waiting when the window is reopened from the tray.
 */
export function PowerConsentStrip({ status }: { status: LocalLlmStatus | null }) {
  if (!status) return null;
  const power = powerOf(status);
  if (!power.consent_needed) return null;
  return (
    <Callout
      tone="info"
      variant="strip"
      size="md"
      body="ink"
      live
      className="flex flex-wrap items-start justify-between gap-3"
    >
      <PowerConsentAsk power={power} />
    </Callout>
  );
}

/**
 * The count after the plug was pulled: what is about to move, and the two ways to answer it. Someone
 * who does nothing gets what they chose in Settings.
 *
 * It floats above everything, Settings and setup included, because five seconds are over before
 * anybody finds a strip behind a page. Never focused, for the same reason as the question above. The
 * seconds are counted here from the one snapshot that said so; a screen reader hears them once.
 */
export function PowerMoveCard({ status }: { status: LocalLlmStatus | null }) {
  const power = status ? powerOf(status) : null;
  const from = power?.moving ? power.moves_in : null;
  const [left, setLeft] = useState<number | null>(from);
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    setLeft(from);
    setAnswered(false);
    if (from === null) return;
    const end = Date.now() + from * 1000;
    const tick = setInterval(() => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000))), 250);
    return () => clearInterval(tick);
    // A new snapshot is a new count, also when it says the same number.
  }, [from, status]);

  if (!power || from === null || left === null || answered) return null;
  const answer = (toCloud: boolean) => {
    setAnswered(true);
    void answerBatteryMove(toCloud).catch(() => setAnswered(false));
  };
  return (
    <div
      role="status"
      className="pm-paper fixed bottom-4 left-1/2 z-[60] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-3 rounded-[var(--radius)] border border-border2 bg-bg px-4 py-3 text-sm text-ink shadow-lg"
    >
      <VisuallyHidden>{movingLine(power, from)}</VisuallyHidden>
      <span aria-hidden className="tabular-nums">
        {movingLine(power, left)}
      </span>
      <span className="flex gap-2">
        <Button variant="primary" size="sm" onClick={() => answer(true)}>
          {say("Switch now")}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => answer(false)}>
          {say("Stay here")}
        </Button>
      </span>
    </div>
  );
}

/**
 * The question and its three answers, shared by the strip and Settings → AI & Models → On battery
 * (the Settings overlay covers the strip, so the section asks inline too). Renders two siblings —
 * the words and the buttons — for the caller's own flex row to lay out.
 *
 * The safe answer comes first. "Keep using local" is the in-memory override, so PM asks again after
 * a restart; "Never switch" is the persistent no, stored as threshold 0.
 *
 * `inSettings`: asked from inside On battery itself, where the controls are just under the question —
 * so it says so, instead of sending someone to the section they are already in.
 */
export function PowerConsentAsk({
  power,
  inSettings = false,
}: {
  power: PowerView;
  inSettings?: boolean;
}) {
  // "sent" stays disabled until a snapshot arrives AFTER the answer: every one of these commands
  // pings the status, and that snapshot either unmounts this or, if it still asks, hands the buttons
  // back. Re-enabling on the resolve alone would offer a second answer to a question already gone.
  const [busy, setBusy] = useState<"sending" | "sent" | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setBusy((b) => (b === "sent" ? null : b));
  }, [power]);

  function answer(send: () => Promise<void>) {
    setBusy("sending");
    setFailed(false);
    void send().then(
      () => setBusy("sent"),
      () => {
        setBusy(null);
        setFailed(true);
      },
    );
  }

  const asked = scopeOf(askedAbout(power));
  const disabled = busy !== null;
  // A model in Ollama's cloud is never called local, and the setting is named to match.
  const keep = anyInCloud(power) ? say("Don't move it") : say("Keep using local");
  return (
    <>
      <div className="min-w-0 flex-1 space-y-1">
        <p>{consentText(power)}</p>
        <p className="text-xs">
          {inSettings
            ? say(
                'PM asks this once. If something else becomes able to move later, it asks once about that too. "{keep}" lasts until you quit PM, and PM asks again next time. You can change any of this below.',
                { keep },
              )
            : say(
                'PM asks this once. If something else becomes able to move later, it asks once about that too. "{keep}" lasts until you quit PM, and PM asks again next time. You can change any of this in Settings → AI & Models → On battery.',
                { keep },
              )}
        </p>
        {failed && <p className="text-xs text-st-due">{say("Couldn't save that. Try again.")}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => answer(() => keepLocalOnBattery(true))}
        >
          {keep}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={disabled || asked == null}
          // The yes is about exactly the roles the question named, and covers nothing else.
          onClick={() => {
            if (asked) answer(() => setLocalPowerPolicy({ consent: asked }));
          }}
        >
          {say("Use the cloud on battery")}
        </Button>
        <Button
          variant="tertiary"
          size="sm"
          disabled={disabled}
          onClick={() => answer(() => setLocalPowerPolicy({ threshold: 0 }))}
        >
          {say("Never switch on battery")}
        </Button>
      </div>
    </>
  );
}
