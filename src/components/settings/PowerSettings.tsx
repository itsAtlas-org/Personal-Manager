// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Power: power saving, by hand or when a laptop is unplugged, what PM then does less of, and the
// settings on other pages that cost power too, each with what it is now.
//
// Everything is as Rust says it is (`lib/powerSaving.ts`). A press is shown at once and the next answer
// replaces it. Each choice stays where it is made: the ones on other pages are only pointed at.

import { useEffect, useState, type ReactNode } from "react";

import { BACKUP_FREQUENCY_LABEL } from "../../lib/backup";
import { getBackupSchedule, savePowerNow, setPowerSaving } from "../../lib/ipc";
import { localAiShown, useLocalAiSwitch } from "../../lib/localAiSwitch";
import { readWhen, whenOptions, whenValue } from "../../lib/powerRoute";
import { readPowerSaving, usePowerSaving } from "../../lib/powerSaving";
import type { BackupSchedule, PowerSave, PowerSaving } from "../../lib/types";
import { say } from "../../kit/lib/words";
import { useTheme } from "../../theme";
import { Button, Callout, Explain, SectionLabel, Select, SettingRow, Toggle } from "../ui";
import { ModelsOnBattery } from "./ModelsOnBattery";
import { CONNECTOR_ANCHORS, type SettingsTab } from "./registry";
import type { IndexingSpeed } from "./useIndexingSpeed";

/** How often the charge is read again while the page is open. */
const READ_EVERY_MS = 30_000;

/** What can be ticked, and what PM then does instead. */
const SAVES: readonly { what: PowerSave; label: string; detail: string }[] = [
  {
    what: "files",
    label: say("Reading files"),
    detail: say("New files are read slowly, with pauses. Reading old ones again waits."),
  },
  {
    what: "checks",
    label: say("Checking for updates"),
    detail: say("Mail, calendars, contacts and cloud files, a quarter as often."),
  },
  {
    what: "models",
    label: say("The model on this computer"),
    detail: say("Summaries, titles and plans PM writes by itself wait."),
  },
  {
    what: "backups",
    label: say("Automatic backups"),
    detail: say("One that is due waits until you plug in, two days at most."),
  },
  {
    what: "motion",
    label: say("Animations"),
    detail: say("Nothing moves, whatever you chose under Motion."),
  },
  {
    what: "light",
    label: say("Light effects"),
    detail: say("No pointer light, click ripples or blurred glass."),
  },
];

export function PowerSettings({
  indexing,
  onTab,
  inSetup = false,
}: {
  indexing: IndexingSpeed["speed"];
  onTab: (tab: SettingsTab, place?: string) => void;
  inSetup?: boolean;
}) {
  const stored = usePowerSaving();
  const [pressed, setPressed] = useState<Partial<PowerSaving>>({});
  // Every answer is the truth.
  useEffect(() => setPressed({}), [stored]);
  const [error, setError] = useState<string | null>(null);
  const localAi = localAiShown(useLocalAiSwitch());

  useEffect(() => {
    void readPowerSaving();
    const timer = setInterval(() => void readPowerSaving(), READ_EVERY_MS);
    return () => clearInterval(timer);
  }, []);

  const saver = stored && { ...stored, ...pressed };
  function write(patch: Partial<PowerSaving>, send: () => Promise<void>) {
    setError(null);
    setPressed((was) => ({ ...was, ...patch }));
    send()
      .catch((e: unknown) => {
        setPressed({});
        setError(String(e));
      })
      .finally(() => void readPowerSaving());
  }
  const choose = (patch: Partial<Pick<PowerSaving, "auto" | "level" | "wait" | "what">>) =>
    write(patch, () => setPowerSaving(patch));

  return (
    <div data-help="settings-power">
      {error && <Callout className="mt-2">{error}</Callout>}

      <div id="sec-power-saving" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("What does power saving do?")}>
              <p>
                {say(
                  "PM does less by itself, in the ways ticked under What it saves on. What you ask for still happens at once: Refresh, a question, adding a file. Reminders still come on time.",
                )}
              </p>
              <p>
                {say(
                  "Your own settings stay as they are, and count again when it ends. While it is on there is a leaf at the top of the window.",
                )}
              </p>
            </Explain>
          }
        >
          {say("Power saving")}
        </SectionLabel>
        <div className="pm-set-rows mt-4">
          <SettingRow
            label={say("Save power now")}
            description={saver ? nowText(saver) : undefined}
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={!!saver?.why}
                disabled={!saver}
                onChange={(on) =>
                  write({ why: on ? "you" : null, saving: on && saver ? saver.what : [] }, () =>
                    savePowerNow(on),
                  )
                }
              />
            )}
          </SettingRow>
          <SettingRow
            label={say("Save power when unplugged")}
            description={
              saver && isDesktop(saver)
                ? say("PM found no battery here, so this changes nothing.")
                : undefined
            }
            explain={
              <Explain title={say("When does it start and stop?")}>
                <p>
                  {say(
                    "It starts when you unplug and stops soon after you plug in. With a charge, PM waits a minute first, so carrying the laptop to another room changes nothing.",
                  )}
                </p>
                <p>
                  {say(
                    "If you switch it off while unplugged, it stays off until you have plugged in once.",
                  )}
                </p>
              </Explain>
            }
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={!!saver?.auto}
                disabled={!saver}
                onChange={(auto) => choose({ auto })}
              />
            )}
          </SettingRow>
          {saver?.auto && (
            <SettingRow label={say("How soon")}>
              {(a11y) => (
                <Select
                  {...a11y}
                  value={whenValue(saver.level, saver.wait)}
                  onChange={(e) => choose(readWhen(e.target.value))}
                >
                  {whenOptions(saver.level, saver.wait).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              )}
            </SettingRow>
          )}
        </div>
      </div>

      <div id="sec-power-what" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("What happens to what waits?")}>
              <p>
                {say(
                  "PM catches up by itself when power saving ends. Nothing is left out for good, and a first backup never waits.",
                )}
              </p>
              <p>
                {say(
                  "You can still ask the model on this computer. If a model may move to the cloud on battery, it moves as soon as power saving starts.",
                )}
              </p>
            </Explain>
          }
        >
          {say("What it saves on")}
        </SectionLabel>
        <fieldset className="mt-3 space-y-1" disabled={!saver}>
          <legend className="sr-only">{say("What it saves on")}</legend>
          {SAVES.map(({ what, label, detail }) => (
            <label
              key={what}
              className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-surface"
            >
              <input
                type="checkbox"
                checked={saver?.what.includes(what) ?? false}
                onChange={(e) =>
                  saver &&
                  choose({
                    what: e.target.checked
                      ? [...saver.what, what]
                      : saver.what.filter((w) => w !== what),
                  })
                }
                className="mt-0.5 accent-[var(--accent)]"
              />
              <span className="min-w-0">
                <span className="block text-sm text-ink2">{label}</span>
                <span className="block text-xs text-ink4">{detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </div>

      {!inSetup && localAi && <ModelsOnBattery onOpen={(place) => onTab("ai", place)} />}
      {!inSetup && <Elsewhere indexing={indexing} localAi={localAi} onTab={onTab} />}
    </div>
  );
}

const isDesktop = (saver: PowerSaving) => saver.source === "ac" && !saver.has_battery;

/** Whether it is on and until when, and the charge. */
function nowText(saver: PowerSaving): string {
  const state =
    saver.why === "you"
      ? say("On until you switch it off.")
      : saver.why === "battery"
        ? say("On until you plug in.")
        : saver.held
          ? say("Off until you have plugged in once.")
          : "";
  const charge = { percent: saver.percent ?? 0 };
  const power =
    saver.source === "battery"
      ? saver.percent === null
        ? say("On battery.")
        : say("On battery, {percent}% left.", charge)
      : saver.source === "ac" && saver.has_battery
        ? saver.percent === null
          ? say("Plugged in.")
          : say("Plugged in, {percent}% charged.", charge)
        : "";
  return [state, power].filter(Boolean).join(" ") || say("Off.");
}

/** What costs power and is chosen on another page, with what it is now. */
function Elsewhere({
  indexing,
  localAi,
  onTab,
}: {
  indexing: IndexingSpeed["speed"];
  localAi: boolean;
  onTab: (tab: SettingsTab, place?: string) => void;
}) {
  const { motion } = useTheme();
  const [backups, setBackups] = useState<BackupSchedule | null>(null);
  useEffect(() => {
    let here = true;
    getBackupSchedule()
      .then((schedule) => here && setBackups(schedule))
      .catch(() => {
        // The row then says no value, and its page says why.
      });
    return () => {
      here = false;
    };
  }, []);
  const motions = { full: say("Full"), calm: say("Calm"), off: say("Off") };
  const row = (label: string, value: string | null, open: () => void): ReactNode => (
    <SettingRow label={label} aside={value && <span className="text-sm text-ink3">{value}</span>}>
      {(a11y) => (
        <Button
          variant="tertiary"
          size="sm"
          aria-describedby={a11y["aria-labelledby"]}
          onClick={open}
        >
          {say("Change")}
        </Button>
      )}
    </SettingRow>
  );
  return (
    <div id="sec-power-more" data-settings-section className="pm-set-section">
      <SectionLabel>{say("Also uses power")}</SectionLabel>
      <div className="pm-set-rows mt-4">
        {row(say("Indexing speed"), indexing === "gentle" ? say("Gentle") : say("Fast"), () =>
          onTab("connectors", CONNECTOR_ANCHORS.speed),
        )}
        {row(say("Motion and pointer light"), motions[motion], () =>
          onTab("look", "sec-look-motion"),
        )}
        {localAi && row(say("Model memory"), null, () => onTab("ai", "sec-localai-lifecycle"))}
        {row(say("Automatic backups"), backups && BACKUP_FREQUENCY_LABEL[backups.frequency], () =>
          onTab("backup", "sec-backup-auto"),
        )}
      </div>
    </div>
  );
}
