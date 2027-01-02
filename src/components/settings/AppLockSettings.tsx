// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Data & Security, "App lock". On Linux the system asks (polkit), so the row says what the person
// can answer with there, or why this system can't ask, with a button where one step is all that is missing.
// Under it, while it is on: when PM locks itself.

import { useEffect, useState } from "react";

import {
  appLockMethods,
  lockApp,
  setAppLock,
  setAppLockRules,
  setUpAppLock,
  unlockApp,
} from "../../lib/ipc";
import { IS_LINUX, IS_MAC } from "../../lib/setupGuide";
import type { AppLockMethods, AppLockRules, AppLockStatus } from "../../lib/types";
import { Button, Explain, Select, SettingRow, Toggle } from "../ui";
import { say } from "../../kit/lib/words";

/** What opens PM on this Linux computer. */
function opensWith(methods: AppLockMethods | null): string {
  const finger = methods?.fingerprint === "ready";
  if (finger && methods?.face)
    return say("PM opens with your face, your fingerprint or your password.");
  if (finger) return say("PM opens with your fingerprint or your password.");
  if (methods?.face) return say("PM opens with your face or your password.");
  return say("PM opens with the password you sign in to this computer with.");
}

/** What is missing before the reader of this computer opens PM too. */
function readerHint(methods: AppLockMethods | null): string | null {
  if (methods?.fingerprint === "no_finger")
    return say(
      "This computer has a fingerprint reader. Add a finger in your system’s settings, under users, and PM opens with it too.",
    );
  if (methods?.fingerprint === "not_used")
    return say(
      "You have a fingerprint saved, but your system doesn’t ask for it in windows like this one. On Fedora, “sudo authselect enable-feature with-fingerprint” changes that.",
    );
  return null;
}

function whyNot(status: AppLockStatus): string {
  switch (status.why_not) {
    case "needs_setup":
      return say(
        "Your system doesn’t know PM’s app lock yet. Setting it up adds one small file, and asks for an administrator’s password.",
      );
    case "no_service":
      return say(
        "Not available here: PM found no service on this system that can check who you are (polkit).",
      );
    case "always_yes":
      return say(
        "Not available here: this system’s rules let everybody through without asking, so a lock would protect nothing.",
      );
    case "always_no":
      return say(
        "Not available here: this system’s rules never let PM check who you are, so PM would never open.",
      );
    default:
      return say("Needs Windows Hello, or a password on a Mac. Neither is set up on this device.");
  }
}

/** What PM offers (`autolock::AFTER`). */
const AFTER: readonly { minutes: number; label: string }[] = [
  { minutes: 5, label: say("After 5 minutes") },
  { minutes: 10, label: say("After 10 minutes") },
  { minutes: 15, label: say("After 15 minutes") },
  { minutes: 30, label: say("After 30 minutes") },
  { minutes: 60, label: say("After 1 hour") },
  { minutes: 120, label: say("After 2 hours") },
  { minutes: 0, label: say("Never") },
];

interface Props {
  /** Null until it has been read. */
  status: AppLockStatus | null;
  /** Something changed: read the status again. */
  onChanged: () => Promise<void>;
  onError: (message: string | null) => void;
}

export function AppLockSettings({ status, onChanged, onError }: Props) {
  const [busy, setBusy] = useState(false);
  const [methods, setMethods] = useState<AppLockMethods | null>(null);
  const available = status?.available ?? false;

  useEffect(() => {
    if (!IS_LINUX || !available) return;
    let here = true;
    appLockMethods()
      .then((m) => here && setMethods(m))
      .catch(() => {});
    return () => {
      here = false;
    };
  }, [available]);

  /** `step` says what to tell the person, or null when all went well. */
  async function run(step: () => Promise<string | null>) {
    onError(null);
    setBusy(true);
    try {
      const said = await step();
      if (said) onError(said);
      await onChanged();
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const toggle = (next: boolean) =>
    run(async () => {
      // Once before it is on, so nobody finds out at the next start that their system can't ask.
      if (next && status?.prove_first && !(await unlockApp()))
        return say("Your system didn’t confirm that it’s you, so app lock stays off.");
      await setAppLock(next);
      return null;
    });

  const setUp = () =>
    run(async () =>
      (await setUpAppLock()) ? null : say("Setting up app lock was cancelled. Nothing changed."),
    );

  const rules = status?.rules;
  const choose = (next: Partial<AppLockRules>) =>
    run(async () => {
      if (rules) await setAppLockRules({ ...rules, ...next });
      return null;
    });
  const lockNow = () =>
    run(async () =>
      (await lockApp())
        ? null
        : say("PM couldn’t lock itself: this device can’t check who you are now."),
    );

  const hint = readerHint(methods);
  const row = (
    // The "not available" lines say why the switch beside them is dead, so they stay on the page, as the
    // row's `description` (which names them to the switch). They are <span>s inside the row's one <p>: a
    // nested <p> is invalid.
    <SettingRow
      label={say("App lock")}
      emphasis="strong"
      spacing="none"
      explain={
        available ? (
          <Explain title={say("What does app lock do?")}>
            {IS_LINUX ? (
              <>
                <p>
                  {say(
                    "PM has your system ask that it’s you before it opens, in the same window as for changes to the system. PM only learns yes or no, never your password, fingerprint or face.",
                  )}
                </p>
                <p>
                  {say(
                    "Some systems wait for the fingerprint first and take the password only once that has run out, after about ten seconds.",
                  )}
                </p>
                <p>
                  {say(
                    "PM asks once when you turn this on, to make sure that it works. A face needs Howdy, set up for the whole system.",
                  )}
                </p>
              </>
            ) : IS_MAC ? (
              <p>
                {say(
                  "Asks for Touch ID or your Mac’s password before PM opens. PM only learns yes or no. It asks once when you turn this on, to make sure that it works.",
                )}
              </p>
            ) : (
              <p>{say("Asks for Windows Hello (face, fingerprint or PIN) before PM opens.")}</p>
            )}
            <p>
              {say(
                "While PM runs it locks itself again, as you choose below. What you were doing stays as it was, and syncing, backups and a meeting being recorded go on.",
              )}
            </p>
            <p>
              {say(
                "PM also asks that it’s you before an export, a backup that you start or set up, before another app or device may read it, and before this lock is turned off. Your answer is good for two minutes.",
              )}
            </p>
            <p>
              {say(
                "It is a lock for the window: your store is encrypted on disk either way, and it doesn’t protect against another program on your computer.",
              )}
            </p>
          </Explain>
        ) : undefined
      }
      description={
        status === null ? undefined : available ? (
          IS_LINUX ? (
            <>
              <span className="block">{opensWith(methods)}</span>
              {hint && <span className="mt-1 block">{hint}</span>}
            </>
          ) : undefined
        ) : (
          <>
            <span className="block">{whyNot(status)}</span>
            {status.enabled && (
              <span className="mt-1 block">
                {say(
                  "You turned app lock on, but this device can't verify, so PM opens without it here. The setting stays saved and works again on a device that can verify.",
                )}
              </span>
            )}
          </>
        )
      }
      aside={
        status?.why_not === "needs_setup" ? (
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            onClick={() => void setUp()}
            disabled={busy}
          >
            {busy ? say("Setting up…") : say("Set it up")}
          </Button>
        ) : undefined
      }
    >
      {(a11y) => (
        <Toggle
          {...a11y}
          // Off where it can't work, whatever is saved: a switch that shows "on" would promise a lock.
          checked={available && (status?.enabled ?? false)}
          onChange={(v) => void toggle(v)}
          disabled={!available}
          busy={busy}
          title={status === null || available ? undefined : say("Not available on this device")}
        />
      )}
    </SettingRow>
  );
  if (!available || !status?.enabled || !rules) return row;
  return (
    <>
      {row}
      <div className="mt-3">
        <SettingRow label={say("Lock when nobody uses PM")}>
          {(a11y) => (
            <Select
              {...a11y}
              value={rules.after_minutes}
              disabled={busy}
              onChange={(e) => void choose({ after_minutes: Number(e.target.value) })}
            >
              {AFTER.map(({ minutes, label }) => (
                <option key={minutes} value={minutes}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </SettingRow>
        <SettingRow
          label={say("Lock with the computer")}
          description={say("When it sleeps, locks or turns its screen off.")}
        >
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={rules.with_computer}
              busy={busy}
              onChange={(with_computer) => void choose({ with_computer })}
            />
          )}
        </SettingRow>
        <div className="mt-2 flex justify-end">
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void lockNow()}>
            {say("Lock PM now")}
          </Button>
        </div>
      </div>
    </>
  );
}
