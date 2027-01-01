// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Data & Security › Safety check: what stands open on this computer and in PM's own settings
// (`guard/checkup.rs`), a line for each thing, with the way to change it. It says what PM saw and never that
// somebody is safe, and a line that was answered with "That's fine for me" stays quiet until there is
// something else to say.

import { useCallback, useEffect, useState, type ReactNode } from "react";

import { useKeepRead, useLastRead } from "../../lib/kept";
import { safetyAnswer, safetyCheck } from "../../lib/ipc";
import { IS_LINUX, IS_MAC } from "../../lib/setupGuide";
import type { SafetyCheckResult, SafetyLine, SafetySignIn } from "../../lib/types";
import { Button, Callout, Collapsible, Explain, SectionLabel } from "../ui";
import { say, sayCommas, sayCount, sayList } from "../../kit/lib/words";
import type { SettingsTab } from "./registry";

/** Where a line's button goes, and what it says. */
interface Way {
  tab: SettingsTab;
  place?: string;
  label: string;
}

const TITLE: Record<SafetyLine["topic"], string> = {
  disk: say("This computer’s disk"),
  lock: say("App lock"),
  backup: say("Backup"),
  apps: say("Connected apps"),
  devices: say("Linked devices"),
  keys: say("Unused keys"),
  developer: say("Developer mode"),
};

/** How the disk of this system is encrypted. */
function howToEncrypt(): string {
  if (IS_MAC)
    return say("Turn on FileVault in the Mac’s System Settings, under Privacy & Security.");
  if (IS_LINUX)
    return say(
      "Linux mostly encrypts a disk when it is installed, not later. What you can do now is let PM encrypt your documents, under “Your data”.",
    );
  return say(
    "In Windows’ Settings, search for “device encryption” or “BitLocker”, and turn it on there.",
  );
}

/** What PM saw, and what it means for the person. */
function sentence(line: SafetyLine): string {
  const names = sayList(line.names);
  switch (line.why) {
    case "disk_closed":
      return say("Encrypted, so nobody can read your files by taking the disk out.");
    case "disk_closing":
      return say("Your system is encrypting it right now.");
    case "disk_paused":
      return say(
        "BitLocker is paused on it, or not finished. Until it is on, whoever takes this computer can read your files.",
      );
    case "disk_open":
      return say(
        "Not encrypted. Whoever takes this computer, or its disk, can read the files on it without your password.",
      );
    case "disk_open_files_closed":
      return say(
        "Not encrypted, but what you keep in PM is. Whoever takes this computer can still read your other files.",
      );
    case "disk_unknown":
      return say("PM can’t tell whether it is encrypted.");
    case "lock_on":
      return say("On. PM asks who you are, and locks itself again.");
    case "lock_off":
      return say("Off. Anybody at this computer while you’re signed in can open PM and read it.");
    case "lock_never":
      return say("On, but once PM is open it never locks itself again.");
    case "lock_unavailable":
      return say("This computer can’t check who you are, so PM can’t lock.");
    case "backup_recent":
      return line.days
        ? sayCount(line.days, "The last one is {n} day old.", "The last one is {n} days old.")
        : say("The last one is from today.");
    case "backup_old":
      return sayCount(
        line.days ?? 0,
        "The last one is {n} day old. If this computer breaks or gets lost, what you added since is gone.",
        "The last one is {n} days old. If this computer breaks or gets lost, what you added since is gone.",
      );
    case "backup_never":
      return say(
        "PM knows of none. If this computer breaks or gets lost, everything that is only in PM is gone.",
      );
    case "apps_used":
      return say("Every app that can read PM was used in the last 30 days.");
    case "apps_unused":
      return say("Not used for 30 days or longer: {names}. Revoke what you no longer need.", {
        names,
      });
    case "devices_met":
      return say("PM met every device it is linked with in the last 30 days.");
    case "devices_unmet":
      return say(
        "Not met for 30 days or longer: {names}. Unlink a device that is lost or that you no longer use.",
        { names },
      );
    case "keys_unused":
      return say(
        "PM holds a key and doesn’t use it: {names}. Remove it if you no longer need it.",
        {
          names,
        },
      );
    case "developer_on":
      return say("On, so mods that nobody has checked can be installed here.");
  }
}

function wayOf(line: SafetyLine): Way | null {
  switch (line.topic) {
    case "disk":
      return line.why === "disk_open" || line.why === "disk_paused"
        ? { tab: "data", place: "sec-data-data", label: say("Your data") }
        : null;
    case "lock":
      return { tab: "data", place: "sec-data-applock", label: say("App lock") };
    case "backup":
      return { tab: "backup", label: say("Backups") };
    case "apps":
      return { tab: "apps", label: say("Connected apps") };
    case "devices":
      // The linked phones are on the Dev tab, and this is the way there.
      return { tab: "developer", place: "sec-dev-mode", label: say("Developer mode") };
    case "keys":
      return line.names.every((name) => name === "Brave Search")
        ? { tab: "search", place: "sec-search-web", label: say("Web search") }
        : { tab: "ai", place: "sec-ai-keys", label: say("Keys") };
    case "developer":
      return { tab: "developer", place: "sec-dev-mode", label: say("Developer mode") };
  }
}

const SERVICE: Readonly<Record<string, string>> = {
  drive: say("Files"),
  onedrive: say("Files"),
  calendar: say("Calendar"),
  contacts: say("Contacts"),
  mail: say("Email"),
  health: say("Health"),
  live: say("Live search"),
  live_mail: say("Live search"),
  live_calendar: say("Live search"),
};

/** Company names, which stay as they are in every language. */
const PROVIDER: Readonly<Record<string, string>> = {
  google: "Google",
  microsoft: "Microsoft",
  icloud: "Apple",
};

function signInLine(one: SafetySignIn): string {
  const services = [...new Set(one.services.map((s) => SERVICE[s] ?? s))];
  const provider = PROVIDER[one.provider] ?? say("Mail server");
  return say("{provider}: {services}", { provider, services: sayCommas(services) });
}

/** The shape says it without the colour: a disc for a look, a tick, and a dash for what isn't known. */
function Mark({ line }: { line: SafetyLine }) {
  const look = line.state === "look" && !line.answered;
  const color = look ? "var(--st-look)" : line.state === "good" ? "var(--st-track)" : "var(--ink3)";
  const shape: ReactNode = look ? (
    <>
      <circle cx="8" cy="8" r="7" fill="currentColor" stroke="none" />
      <path d="M8 4v5M8 11.5v.5" stroke="var(--bg)" />
    </>
  ) : line.state === "good" ? (
    <path d="M3 8.5 6.5 12 13 4.5" />
  ) : (
    <path d="M4 8h8" />
  );
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className="mt-0.5 h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ color }}
    >
      {shape}
    </svg>
  );
}

function spoken(line: SafetyLine): string {
  if (line.answered) return say("Answered");
  if (line.state === "look") return say("Worth a look");
  return line.state === "good" ? say("In order") : say("Not known");
}

export function SafetyCheck({
  onGo,
}: {
  /** Go to where something is changed. */
  onGo: (tab: SettingsTab, place?: string) => void;
}) {
  const [found, setFound] = useState<SafetyCheckResult | null>(useLastRead("safety", null));
  useKeepRead("safety", found);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const look = useCallback(async () => {
    setBusy(true);
    try {
      setFound(await safetyCheck());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => void look(), [look]);

  async function answer(line: SafetyLine, fine: boolean) {
    setBusy(true);
    try {
      await safetyAnswer(line.mark, fine);
    } catch (e) {
      setError(String(e));
      setBusy(false);
      return;
    }
    await look();
  }

  const open = found?.lines.filter((line) => line.state === "look" && !line.answered).length ?? 0;
  const signIns = found?.sign_ins ?? [];

  return (
    <>
      <SectionLabel
        explain={
          <Explain title={say("What does PM look at here?")}>
            <p>
              {say(
                "Most people lose their data through something small that stood open, not through a clever attack. PM looks at a few such things: whether this computer’s disk is encrypted, the app lock, your last backup, and apps, devices and keys you haven’t used for a while.",
              )}
            </p>
            <p>
              {say(
                "It looks when you open this page, on this computer, and sends nothing anywhere. It changes nothing by itself.",
              )}
            </p>
            <p>
              {say(
                "It tells you what it saw. It can’t tell you that you are safe, because it can’t see everything.",
              )}
            </p>
          </Explain>
        }
      >
        {say("Safety check")}
      </SectionLabel>

      {error && <Callout className="mt-2">{error}</Callout>}

      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="m-0 text-sm text-ink2" role="status">
          {found === null
            ? busy
              ? say("Looking…")
              : ""
            : open === 0
              ? say("Nothing here needs a look right now.")
              : sayCount(open, "{n} thing is worth a look.", "{n} things are worth a look.")}
        </p>
        <Button variant="secondary" size="sm" onClick={() => void look()} disabled={busy}>
          {say("Look again")}
        </Button>
      </div>

      {found && (
        <ul className="m-0 mt-2 flex list-none flex-col p-0">
          {found.lines.map((line) => {
            const asks = line.state === "look" && !line.answered;
            const way = wayOf(line);
            return (
              <li key={line.topic} className="flex items-start gap-3 py-2">
                <Mark line={line} />
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-sm font-medium text-ink">
                    {TITLE[line.topic]}
                    <span className="sr-only">: {spoken(line)}</span>
                  </p>
                  <p className="m-0 text-sm text-ink2 [overflow-wrap:anywhere]">{sentence(line)}</p>
                  {asks && line.topic === "disk" && (
                    <p className="m-0 mt-1 text-sm text-ink2">{howToEncrypt()}</p>
                  )}
                  {line.answered && (
                    <p className="m-0 text-sm text-ink3">{say("You said that’s fine for you.")}</p>
                  )}
                  {(asks || line.answered) && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {asks && way && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => onGo(way.tab, way.place)}
                        >
                          {say("Open “{place}”", { place: way.label })}
                        </Button>
                      )}
                      <Button
                        variant="tertiary"
                        size="sm"
                        className={asks ? undefined : "-ml-2"}
                        disabled={busy}
                        onClick={() => void answer(line, asks)}
                      >
                        {asks ? say("That’s fine for me") : say("Remind me of it again")}
                      </Button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {signIns.length > 0 && (
        <div className="mt-2">
          <Collapsible
            defaultOpen={false}
            title={sayCount(
              signIns.length,
              "PM is signed in to {n} account",
              "PM is signed in to {n} accounts",
            )}
          >
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
              {signIns.map((one) => (
                <li key={`${one.provider} ${one.account}`} className="[overflow-wrap:anywhere]">
                  <span className="text-ink">{one.account}</span>{" "}
                  <span className="text-ink2">{signInLine(one)}</span>
                </li>
              ))}
            </ul>
            <p className="mb-0 mt-2 text-sm text-ink2">
              {say("Disconnect an account you no longer need PM to read.")}
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => onGo("connectors")}
            >
              {say("Open “{place}”", { place: say("Connectors") })}
            </Button>
          </Collapsible>
        </div>
      )}
    </>
  );
}
