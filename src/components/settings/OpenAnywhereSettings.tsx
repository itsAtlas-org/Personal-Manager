// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import {
  changeOpenAnywhereKey,
  getOpenAnywhere,
  onOpenAnywhereStatus,
  setOpenAnywhere,
} from "../../lib/ipc";
import { useNav } from "../../lib/nav";
import { acceleratorOf, openChoices, openCommand } from "../../lib/openAnywhere";
import { PLATFORM } from "../../lib/setupGuide";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { OpenAnywhereChoice, OpenAnywhereStatus } from "../../lib/types";
import { CommandLine } from "../localai/CommandLine";
import {
  Button,
  Callout,
  SectionInfo,
  SectionLabel,
  SegmentedControl,
  Select,
  SettingRow,
  Toggle,
} from "../ui";

/** What the Copilot key sends, as `accelerator.rs` writes it. */
const COPILOT_KEY = "Shift+Super+F23";

/** General → Open PM from anywhere (#1310): the key, and what it opens. On Linux the desktop records and
 *  keeps the key, so this shows what it says; on Windows and a Mac PM records it here. */
export function OpenAnywhereSettings() {
  const [status, setStatus] = useState<OpenAnywhereStatus | null>(null);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { resolved } = useNav();

  useEffect(() => {
    let alive = true;
    const read = () => {
      getOpenAnywhere()
        .then((s) => alive && setStatus(s))
        .catch(() => {});
    };
    read();
    const stop = subscribeUntilCleanup(() => onOpenAnywhereStatus(read));
    return () => {
      alive = false;
      stop();
    };
  }, []);

  async function change(part: Partial<OpenAnywhereChoice>) {
    if (!status) return;
    const { enabled, target, go, accelerator } = status;
    setBusy(true);
    setError(null);
    try {
      setStatus(await setOpenAnywhere({ enabled, target, go, accelerator, ...part }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // Bound anew at every render, as `change` reads the status it was made with.
  useEffect(() => {
    if (!recording) return;
    function onKey(e: KeyboardEvent) {
      // Every key is the recorder's while it waits, or Escape would close Settings and a letter type.
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (e.key === "Escape") {
        setRecording(false);
        return;
      }
      const accelerator = acceleratorOf(e, PLATFORM === "windows");
      if (accelerator) {
        setRecording(false);
        void change({ accelerator });
      }
    }
    const stop = () => setRecording(false);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", stop);
    };
  });

  if (!status) return null;
  const choices = openChoices([...resolved.shown, ...resolved.hidden], status.target);
  const byCommand = status.method === "command";
  const command = <CommandLine command={openCommand(status, status.target)} />;

  return (
    <div
      id="sec-general-open"
      data-settings-section
      className="pm-set-section pm-set-rows"
      data-help="settings-open-anywhere"
    >
      <SectionLabel>Open PM from anywhere</SectionLabel>
      {!byCommand && (
        <SettingRow label="Open PM with a key">
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={status.enabled}
              busy={busy}
              onChange={(enabled) => void change({ enabled })}
            />
          )}
        </SettingRow>
      )}
      {status.enabled && !byCommand && (
        <SettingRow label="Key">
          {(a11y) => (
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
              <span
                role="status"
                className="min-w-0 truncate text-xs text-ink3"
                data-testid="open-key"
              >
                {recording ? "Press the key now, or Escape" : keyWords(status)}
              </span>
              {status.method === "keys" ? (
                <>
                  <Button
                    aria-label={
                      recording
                        ? "Cancel recording"
                        : status.accelerator
                          ? "Change the key"
                          : "Record a key"
                    }
                    aria-describedby={a11y["aria-describedby"]}
                    variant="tertiary"
                    size="sm"
                    disabled={busy}
                    onClick={() => setRecording((on) => !on)}
                  >
                    {recording ? "Cancel" : status.accelerator ? "Change" : "Record"}
                  </Button>
                  {PLATFORM === "windows" && status.accelerator !== COPILOT_KEY && (
                    <Button
                      variant="tertiary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void change({ accelerator: COPILOT_KEY })}
                    >
                      Use the Copilot key
                    </Button>
                  )}
                </>
              ) : (
                status.can_change && (
                  <Button
                    aria-label="Change the key"
                    aria-describedby={a11y["aria-describedby"]}
                    variant="tertiary"
                    size="sm"
                    onClick={() => void changeOpenAnywhereKey().catch((e) => setError(String(e)))}
                  >
                    Change
                  </Button>
                )
              )}
            </div>
          )}
        </SettingRow>
      )}
      <SettingRow label="What it opens">
        {(a11y) => (
          <Select
            {...a11y}
            compact
            value={status.target}
            onChange={(e) => void change({ target: e.target.value })}
          >
            <option value="last">PM, as you left it</option>
            {choices.gone && <option value={choices.gone.word}>{choices.gone.label}</option>}
            <optgroup label="A tab">
              {choices.tabs.map((c) => (
                <option key={c.word} value={c.word}>
                  {c.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="A window of its own">
              {choices.windows.map((c) => (
                <option key={c.word} value={c.word}>
                  {c.label}
                </option>
              ))}
            </optgroup>
            <option value="new-document">A new document</option>
          </Select>
        )}
      </SettingRow>
      {status.can_choose_desktop && (
        <SettingRow label="When it is on another desktop">
          {(a11y) => (
            <SegmentedControl
              {...a11y}
              value={status.go}
              onChange={(go) => void change({ go })}
              options={[
                { value: "there", label: "Go there" },
                { value: "here", label: "Bring it here" },
              ]}
            />
          )}
        </SettingRow>
      )}
      {(error ?? status.error) && (
        <Callout tone="danger" size="sm" role="alert">
          {error ?? status.error}
        </Callout>
      )}
      {byCommand && (
        <div className="mt-2 text-xs text-ink3">
          PM can&rsquo;t have a key of its own here. Add this command in your system&rsquo;s own
          shortcut settings instead:
          {command}
        </div>
      )}
      <SectionInfo title="How the key works" helpId="settings-open-anywhere">
        <p>
          A locked PM still asks you to unlock it first.
          {byCommand
            ? " The command starts PM if it isn’t running, and you can add one for each thing you want to open."
            : " The key works while PM is behind its tray icon, but not once you have quit PM."}
        </p>
        {!byCommand && (
          <>
            {PLATFORM === "linux" && (
              <p>
                Your desktop asks for the key and keeps it, in its own shortcut settings. KDE
                can&rsquo;t record a Copilot key yet: it doesn&rsquo;t recognise what that key
                sends. Pick another key for now.
              </p>
            )}
            {PLATFORM === "windows" && (
              <p>
                Windows may keep the Copilot key for itself. If pressing it opens something else,
                record another key.
              </p>
            )}
            <div>
              This command does the same, and starts PM if it isn&rsquo;t running. Your
              system&rsquo;s shortcut settings can give it a key too, one for each thing you want to
              open:
              {command}
            </div>
          </>
        )}
      </SectionInfo>
    </div>
  );
}

/** The key as it is now, in a few words. */
function keyWords(status: OpenAnywhereStatus): string {
  switch (status.state) {
    case "ready":
      return status.key_label;
    case "waiting":
      return "Waiting for your desktop: it may be asking you for the key";
    case "failed":
      return "Not set up";
    default:
      return "No key yet";
  }
}
