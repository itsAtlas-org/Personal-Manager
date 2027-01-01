// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Data & Security, "App lock". On Linux the system asks (polkit), so the row says what the person
// can answer with there, or why this system can't ask, with a button where one step is all that is missing.

import { useEffect, useState } from "react";

import { appLockMethods, setAppLock, setUpAppLock, unlockApp } from "../../lib/ipc";
import { IS_LINUX } from "../../lib/setupGuide";
import type { AppLockMethods, AppLockStatus } from "../../lib/types";
import { Button, Explain, SettingRow, Toggle } from "../ui";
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
      return say(
        "Requires Windows Hello or a configured biometric. Not available on this device yet.",
      );
  }
}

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

  const hint = readerHint(methods);
  return (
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
            ) : (
              <p>{say("Asks for Windows Hello (face, fingerprint or PIN) before PM opens.")}</p>
            )}
            <p>
              {say(
                "It is a convenience lock for the window: your store is encrypted on disk either way. It takes effect the next time you open PM.",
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
}
