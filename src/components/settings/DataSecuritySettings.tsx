// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import { useKeepRead, useLastRead } from "../../lib/kept";
import {
  appLockStatus,
  dataLocations,
  getWipeOnDelete,
  openDataFolder,
  setAppLock,
  setWipeOnDelete,
} from "../../lib/ipc";
import { IS_LINUX } from "../../lib/setupGuide";
import type { AppLockStatus, DataLocations } from "../../lib/types";
import { ExportDataDialog } from "../ExportDataDialog";
import { RemovePmData } from "../RemovePmData";
import { VaultCard } from "../VaultCard";
import { RecordSettings } from "./RecordSettings";
import { Button, Callout, Explain, SectionInfo, SectionLabel, SettingRow, Toggle } from "../ui";
import { say, sayWith } from "../../kit/lib/words";

/** The Data & Security Settings tab. Self-contained: the app-lock toggle and the export/reveal
 *  actions each persist/run immediately through their own IPC calls, so there's nothing to batch —
 *  errors surface inline here (the StorageSettings pattern), not in a shared footer. */
export function DataSecuritySettings() {
  const [appLock, setAppLockState] = useState<AppLockStatus | null>(useLastRead("app-lock", null));
  useKeepRead("app-lock", appLock);
  const [where, setWhere] = useState<DataLocations | null>(useLastRead("data-folder", null));
  useKeepRead("data-folder", where);
  // Unknown until read (a locked vault can't say), and the switch waits for it.
  const [wipe, setWipe] = useState<boolean | null>(useLastRead("wipe", null));
  useKeepRead("wipe", wipe);
  const [exportOpen, setExportOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    appLockStatus()
      .then(setAppLockState)
      .catch(() => {});
    dataLocations()
      .then(setWhere)
      .catch(() => {});
    getWipeOnDelete()
      .then(setWipe)
      .catch(() => {});
  }, []);

  async function toggleWipe(next: boolean) {
    setError(null);
    try {
      await setWipeOnDelete(next);
      setWipe(next);
    } catch (e) {
      setError(String(e));
    }
  }

  async function toggleAppLock(next: boolean) {
    setError(null);
    try {
      await setAppLock(next);
      setAppLockState((s) => (s ? { ...s, enabled: next } : s));
    } catch (e) {
      setError(String(e));
    }
  }

  async function revealDataFolder() {
    setError(null);
    try {
      await openDataFolder();
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <>
      {error && <Callout className="mt-4">{error}</Callout>}

      {/* Data and Vault were two sections about one folder, and the separation WAS the incident
          (#712): on a Mac the vault path sat as text in one of them while "Open data folder" waited
          about forty lines away in the other, and the two could point at different places. One
          section, with the path beside the button that opens it. It comes first because it opens the
          page with how things stand. The id stays `sec-data-data`: deep links and the rail use it. */}
      <div id="sec-data-data" data-settings-section className="mt-4" data-help="settings-data">
        <SectionLabel
          explain={
            <Explain title={say("What does PM keep, and where?")}>
              <p>
                {say(
                  "Your documents and chats are Markdown files in your data folder, unencrypted so any tool can read them, unless your vault encrypts them.",
                )}
              </p>
              <p>
                {say(
                  "PM’s own database (projects, chats, the search index) sits beside them and is always encrypted.",
                )}
              </p>
              <p>
                {say(
                  "To protect the files when your computer is off or signed out, turn on full-disk encryption: BitLocker on Windows, FileVault on macOS, LUKS on Linux.",
                )}
              </p>
            </Explain>
          }
        >
          {say("Your data")}
        </SectionLabel>

        <VaultCard
          appLock={
            appLock === null
              ? null
              : appLock.available
                ? appLock.enabled
                  ? "On"
                  : say("Off")
                : appLock.enabled
                  ? say("On, but this device can’t check it")
                  : say("Not available on this device")
          }
          location={
            where && (
              <>
                <dt className="text-ink3">{say("Stored in")}</dt>
                <dd className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="break-all font-mono text-xs text-ink">{where.vault_root}</span>
                  <Button variant="secondary" size="sm" onClick={revealDataFolder}>
                    {say("Open data folder")}
                  </Button>
                </dd>
                {/* Named only when it differs. A moved or shared vault genuinely has two folders, the
                    vault and this account's own folder with the pointer to it, and saying nothing
                    about the second is how someone ends up backing up the wrong one. */}
                {where.pointed && (
                  <>
                    <dt className="text-ink3">{say("PM’s own settings")}</dt>
                    <dd className="min-w-0 text-ink">
                      {say("A separate folder on this account:")}{" "}
                      <span className="break-all font-mono text-xs">{where.app_data_dir}</span>
                    </dd>
                  </>
                )}
              </>
            )
          }
        />

        <div className="mt-4">
          <SettingRow
            label={say("Export your data")}
            description={say("A copy to keep: everything, or just your documents.")}
            explain={
              <Explain title={say("What can I export?")}>
                <p>{say("Everything or just your documents, plain or encrypted.")}</p>
                <p>
                  {say(
                    "A plain .zip holds the whole vault. PM’s database stays encrypted inside it, and the file also carries the settings a restore needs, so it is exactly as private as your vault: from a passphrase vault it opens on any computer with that passphrase.",
                  )}
                </p>
                <p>
                  {say(
                    "Encrypted is the same file a backup writes, locked with a passphrase you choose.",
                  )}
                </p>
              </Explain>
            }
          >
            {() => (
              <Button variant="secondary" className="shrink-0" onClick={() => setExportOpen(true)}>
                {say("Export…")}
              </Button>
            )}
          </SettingRow>

          <SettingRow
            label={say("Wipe deleted data")}
            description={say(
              "PM writes over what you delete in its own store. Earlier backups and your files are not covered.",
            )}
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={wipe ?? true}
                onChange={(v) => void toggleWipe(v)}
                disabled={wipe === null}
              />
            )}
          </SettingRow>
          <SectionInfo title={say("What does wiping cover?")}>
            <p>
              {say(
                "It covers PM’s own encrypted store: projects, chats, contacts and the search index. It is not all done the moment you delete. While PM is open, it empties the store’s working file about once a minute.",
              )}
            </p>
            <p>
              {say(
                "Words you deleted can stay in the search index until PM tidies it. A tidy rewrites the whole index, so PM does not do one for every small delete. It keeps to about one an hour, goes sooner once a tenth of the index has been deleted, and also tries as you quit. If PM is busy, locked or closed, all of this waits until it next can.",
              )}
            </p>
            <p>
              {say(
                "It does not reach backups or exports made before you deleted, or files outside the store (such as your documents folder). Turning it back on does not go back over everything deleted while it was off. An SSD, or a file system such as APFS or Btrfs, may also keep old copies of the store underneath. Those stay encrypted.",
              )}
            </p>
            <p>
              {say(
                "With it off, deleted data can stay in the store until PM happens to reuse the space.",
              )}
            </p>
            <p>
              {say(
                "It won’t wear out your SSD. It does write a bit more, but only once over what you delete, not in several passes. In a test on a 200 MB store a tidy wrote about 150 MB, so even one every hour, day and night, is under 4 GB a day. A common 1 TB SSD is made for about 600,000 GB.",
              )}
            </p>
          </SectionInfo>
        </div>
      </div>

      <div
        id="sec-data-applock"
        data-settings-section
        className="mt-6 border-t border-border pt-4"
        data-help="settings-app-lock"
      >
        {/* The two "not available" lines say why the switch beside them is dead, so they stay on the
            page, as the row's `description` (which names them to the switch). Both are <span>s inside
            the row's one <p>: a nested <p> is invalid. */}
        <SettingRow
          label={say("App lock")}
          emphasis="strong"
          spacing="none"
          explain={
            appLock?.available ? (
              <Explain title={say("What does app lock do?")}>
                <p>{say("Asks for Windows Hello (face, fingerprint or PIN) before PM opens.")}</p>
                <p>
                  {say(
                    "It is a convenience lock for the window: your store is encrypted on disk either way. It takes effect the next time you open PM.",
                  )}
                </p>
              </Explain>
            ) : undefined
          }
          description={
            !appLock?.available ? (
              <>
                <span className="block">
                  {IS_LINUX
                    ? say("Not available on Linux yet. Your store is always encrypted at rest.")
                    : say(
                        "Requires Windows Hello or a configured biometric. Not available on this device yet.",
                      )}
                </span>
                {appLock?.enabled && (
                  <span className="mt-1 block">
                    {say(
                      "App lock is on, but this device can't verify — PM opens without it here. The setting stays saved and re-arms on a device that can verify.",
                    )}
                  </span>
                )}
              </>
            ) : undefined
          }
        >
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={appLock?.enabled ?? false}
              onChange={(v) => void toggleAppLock(v)}
              disabled={!appLock?.available}
              title={
                appLock?.available
                  ? undefined
                  : IS_LINUX
                    ? say("Feature not available on Linux yet")
                    : say("Not available on this device")
              }
            />
          )}
        </SettingRow>
      </div>

      <div
        id="sec-data-record"
        data-settings-section
        className="mt-6 border-t border-border pt-4"
        data-help="settings-record"
      >
        <RecordSettings />
      </div>

      <ExportDataDialog open={exportOpen} onClose={() => setExportOpen(false)} />

      <div id="sec-data-remove" data-settings-section className="mt-6 border-t border-border pt-4">
        <RemovePmData biometricAvailable={appLock?.available ?? false} />
      </div>

      <div
        id="sec-data-license"
        data-settings-section
        className="mt-5 border-t border-border pt-4"
        data-help="settings-license"
      >
        <SectionInfo title={say("Licence")}>
          <p>
            {sayWith(
              "PM is free software, licensed under the <link>GNU Affero General Public License v3</link>. © 2026 Bobby Yu.",
              {
                link: (c) => (
                  <a
                    href="https://www.gnu.org/licenses/agpl-3.0.html"
                    target="_blank"
                    rel="noreferrer"
                    className="text-ink3 underline hover:text-ink"
                  >
                    {c}
                  </a>
                ),
              },
            )}
          </p>
          <p>
            {say("Source code:")}{" "}
            <a
              href="https://github.com/itsAtlas-org/Personal-Manager"
              target="_blank"
              rel="noreferrer"
              className="text-ink3 underline hover:text-ink"
            >
              {say("github.com/itsAtlas-org/Personal-Manager")}
            </a>
          </p>
        </SectionInfo>
      </div>
    </>
  );
}
