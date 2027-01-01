// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useKeepRead, useLastRead } from "../lib/kept";
import {
  addLocalFolder,
  listLocalFolders,
  listLocalSubfolders,
  localFolderSyncStatus,
  onLocalChanged,
  onLocalSync,
  removeLocalFolder,
  setLocalDownload,
  setLocalExcludes,
  stopLocalFolderSync,
  syncLocalFolder,
} from "../lib/ipc";
import type { LocalFolder } from "../lib/types";
import { enqueueSync, syncItem } from "../lib/syncQueue";
import { useQueuedSync } from "../lib/useQueuedSync";
import { formatBytes, formatWhen, formatNumber } from "../lib/format";
import { Button, Callout, ConfirmDialog, Explain } from "./ui";
import { newest, useConnectorSummary } from "./connectorSummary";
import { FolderPicker } from "./FolderPicker";
import { SyncProgress } from "./SyncProgress";
import { SyncReport } from "./SyncReport";
import { ConnectorItemRow } from "./ConnectorItemRow";
import { say, sayCount, sayWith } from "../kit/lib/words";

/** Whether a folder's row offers Choose subfolders: only while PM can read the folder, since the picker
 *  walks it. A folder in state "error" can be read (one file in it couldn't), so it has the picker. */
const offersSubfolders = (f: LocalFolder) => f.present && f.state !== "unreachable";

/** What a sentence calls a folder: its name, or its path when another watched folder has that name. */
const nameIn = (all: LocalFolder[], f: LocalFolder) =>
  all.some((o) => o.key !== f.key && o.label === f.label) ? f.path : f.label;

/** What becomes of a folder PM stops watching. PM refuses to add it again while it still watches one
 *  inside or around it (a pair from before #1212), so only a folder on its own can simply come back. */
function afterRemoving(f: LocalFolder, all: LocalFolder[]): string {
  const outer = all.find((o) => o.key === f.inside);
  if (outer) {
    const name = nameIn(all, outer);
    if (f.twice) return say("“{name}” goes on watching the same files.", { name });
    const howBack = offersSubfolders(outer)
      ? ` ${say("To watch its files again, tick it under Choose subfolders on “{name}”.", { name })}`
      : "";
    return say(
      "It is inside “{name}”, and PM won’t add it again while it watches that one.{howBack}",
      { name, howBack },
    );
  }
  const inner = all.find((o) => o.key === f.contains);
  return inner
    ? say("PM goes on watching “{all}” inside it, and won’t add this folder again while it does.", {
        all: nameIn(all, inner),
      })
    : say("Add the folder again to resume.");
}

/** The note on a folder whose files another watched folder, `outer`, takes in as well. PM can't tell
 *  which copy holds the filing that matters, so it changes neither and says how to end up with one. */
function InTwiceNote({ outer, all }: { outer: LocalFolder; all: LocalFolder[] }) {
  const name = nameIn(all, outer);
  const keepThese = offersSubfolders(outer)
    ? say("untick it under Choose subfolders on “{name}”, then sync “{name}”", { name })
    : say("untick it in “{name}” once PM can reach that folder again", { name });
  return (
    <Callout tone="warning" body="ink" className="mt-2 text-ink3">
      {say(
        "This folder is inside “{name}”, so PM has its files twice. To keep this folder’s copies, {keepThese}. To keep the copies from “{name}”, remove this folder from the list. The other copies stay in Documents until you delete them.",
        { name, keepThese },
      )}
    </Callout>
  );
}

const filesIn = ({ files }: LocalFolder["cloud_only"]) =>
  sayCount(files, "{files} file", "{files} files", { files: formatNumber(files) });

/** The files of a folder that are only in the cloud, and whether PM downloads them to read them. Nothing
 *  to say of a folder that has none and was never asked about. */
function OnlyInCloudNote({
  folder: f,
  disabled,
  onDownload,
  onStop,
}: {
  folder: LocalFolder;
  disabled: boolean;
  onDownload: () => void;
  onStop: () => void;
}) {
  const { files, bytes } = f.cloud_only;
  const where = f.icloud ? "iCloud" : say("the cloud");
  const link = "underline hover:text-ink disabled:cursor-not-allowed disabled:opacity-60";
  if (f.download === false) {
    if (files === 0) return null;
    return (
      <p className="mt-1 text-xs text-ink3">
        {sayCount(
          files,
          "{cloudOnly} is only in {where}, so PM hasn’t read it.",
          "{cloudOnly} are only in {where}, so PM hasn’t read them.",
          { cloudOnly: filesIn(f.cloud_only), where },
        )}{" "}
        <button type="button" className={link} disabled={disabled} onClick={onDownload}>
          {sayCount(files, "Download it ({bytes})", "Download them ({bytes})", {
            bytes: formatBytes(bytes),
          })}
        </button>
      </p>
    );
  }
  if (files === 0 && f.download === null) return null;
  return (
    <p className="mt-1 text-xs text-ink3">
      {files > 0
        ? `${say("{cloudOnly} couldn’t be downloaded from {where}. PM tries again at the next sync.", { cloudOnly: filesIn(f.cloud_only), where })} `
        : `${say("PM downloads files that are only in {where}, to read them.", { where })} `}
      <button type="button" className={link} disabled={disabled} onClick={onStop}>
        {say("Stop downloading")}
      </button>
    </p>
  );
}

/**
 * **Local folders** (index-only) — the filesystem connector (board card 6), under the Connectors tab.
 * Unlike the cloud connectors it has no provider and no sign-in: you point PM at a folder on this
 * machine and it indexes the ingestible files inside it. Every file is **index-only** — PM stores a
 * searchable pointer + a short summary, never the bytes; the file stays on disk and is read on demand.
 *
 * After a folder is added and synced once, a live filesystem **watcher** keeps it current in the
 * background (edits re-embed, renames/moves keep the same item, deletes go soft, unmount → unreachable),
 * so "Sync now" is mostly a manual catch-up. The watcher emits `local://changed` when it applies a batch
 * ({@link useDetachedSync}'s `watch`); we refetch the list on that so counts and state badges stay live.
 *
 * The sync runs **detached** in the backend and single-flights, exactly like the Drive/OneDrive
 * connectors — this view shares their {@link useDetachedSync} state machine and their progress/report/stop
 * UI, and restores an in-flight sync's bar from the backend snapshot on (re)mount.
 */
export function LocalFolderConnection() {
  // `null` until the first list arrives. It asks the disk about every folder, so a network share that
  // doesn't answer holds it up, and "no folders yet" would be untrue meanwhile.
  const [listed, setListed] = useState<LocalFolder[] | null>(useLastRead("folders", null));
  useKeepRead("folders", listed);
  const folders = listed ?? [];
  const [confirmRemove, setConfirmRemove] = useState<LocalFolder | null>(null);
  const [confirmDownload, setConfirmDownload] = useState<LocalFolder | null>(null);
  // Which folder's subfolder picker is expanded (one at a time), keyed by folder key.
  const [pickerKey, setPickerKey] = useState<string | null>(null);

  const refreshRef = useRef<() => void>(() => {});
  const nameOf = (key: string) => folders.find((f) => f.key === key)?.label ?? say("Folder");
  const ds = useQueuedSync<Awaited<ReturnType<typeof localFolderSyncStatus>>>(
    "folder",
    nameOf,
    folders.map((f) => f.key),
    {
      subscribe: onLocalSync,
      fetchStatus: localFolderSyncStatus,
      targetOf: (s) => s.folder,
      start: syncLocalFolder,
      stop: stopLocalFolderSync,
      onSettled: () => refreshRef.current(),
      watch: onLocalChanged,
    },
  );
  const { busy, error, setError, syncing, target: syncKey, queued, report, progress } = ds;

  // Answers can come back out of order (one waiting on a share, a later one not), and only the newest
  // question's answer is the list as it stands.
  const asked = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const rows = await listLocalFolders();
      if (mine === asked.current) setListed(rows);
    } catch (e) {
      if (mine === asked.current) setError(String(e));
    }
  }, [setError]);
  useEffect(() => {
    refreshRef.current = () => void refresh();
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // iCloud Drive is added from the Apple row, so a sync can be for a folder this list hasn't heard of.
  const unheardOf = syncKey != null && listed != null && !listed.some((f) => f.key === syncKey);
  useEffect(() => {
    if (unheardOf) void refresh();
  }, [unheardOf, refresh]);

  // Native folder picker → register → index it right away. There's no scope to choose (unlike Drive's
  // My-Drive-vs-folders), so adding a folder means "index this" — we kick off its first sync at once.
  const add = () =>
    ds.run("add", async () => {
      const selected = await open({ directory: true });
      if (!selected) return;
      const key = await addLocalFolder(selected as string);
      await refresh();
      ds.dismissReport();
      const name = (selected as string).split(/[\\/]/).filter(Boolean).pop() ?? say("Folder");
      enqueueSync([syncItem("folder", key, name)]);
    });

  const remove = (key: string) =>
    ds.run("remove", async () => {
      await removeLocalFolder(key);
      await refresh();
    });

  const setDownload = (key: string, download: boolean) =>
    ds.run("download", async () => {
      await setLocalDownload(key, download);
      await refresh();
      if (download) ds.sync(key);
    });

  const anyBusy = busy != null || syncing;

  const needs = [
    folders.some((f) => f.state !== "ok" || !f.present) ? say("A folder can’t be reached") : null,
    folders.some((f) => f.twice) ? say("A folder’s files are in PM twice") : null,
    error ? say("Folders have an error") : null,
  ].filter(Boolean);
  useConnectorSummary(
    "folders",
    listed == null && !error
      ? null
      : {
          names: folders.map((f) =>
            sayCount(f.indexed, "{label}, {n} file", "{label}, {n} files", { label: f.label }),
          ),
          attention: needs.join(". ") || null,
          lastSync: newest(folders.map((f) => f.last_synced_at)),
          syncing,
          syncs: folders
            .filter((f) => f.present)
            .map((f) => syncItem("folder", f.key, nameIn(folders, f))),
        },
  );

  return (
    <div data-help="settings-local-folders">
      <div className="flex items-center gap-1">
        <h4 className="text-sm font-semibold text-ink">{say("Local folders")}</h4>
        <Explain title={say("What does adding a folder do?")}>
          <p>
            {say(
              "PM keeps a searchable pointer and a short summary of each document, and as much of its text as you choose in Settings, under Search. The file stays on your disk. When you ask about one, PM reads it there and gives the matching parts to the AI you chat with.",
            )}
          </p>
          <p>
            {say("PM watches the folder and keeps up as files change, so you needn’t sync again.")}
          </p>
        </Explain>
      </div>
      <p className="text-xs text-ink3">{say("Your files stay on your disk.")}</p>

      {folders.length > 0 && (
        <ul className="conn-list">
          {folders.map((f) => (
            <li key={f.key} className="conn-card">
              <ConnectorItemRow
                title={f.label}
                // "unreachable" is the registry state (a failed sync / removed root); `present:false` is
                // a live check that the path isn't a readable directory right now — surface either.
                reachable={f.state === "ok" && f.present}
                badgeLabel={f.present ? say("unreachable") : say("not found")}
                detail={
                  <p className="mt-0.5 truncate text-xs text-ink4" title={f.path}>
                    {f.path}
                  </p>
                }
                meta={
                  <>
                    {f.last_synced_at
                      ? say("{indexed} indexed · synced {lastSyncedAt}", {
                          indexed: f.indexed,
                          lastSyncedAt: formatWhen(f.last_synced_at),
                        })
                      : say("{indexed} indexed · not synced yet", { indexed: f.indexed })}
                  </>
                }
                syncingThis={syncKey === f.key}
                queued={queued.has(f.key)}
                // Sync stays clickable for folders *not* currently syncing, so one can be queued
                // mid-index; only the syncing row and in-flight add/remove block it.
                syncDisabled={syncKey === f.key || queued.has(f.key) || busy != null}
                onSync={() => ds.sync(f.key)}
                actionLabel={say("Remove")}
                actionDisabled={anyBusy}
                onAction={() => setConfirmRemove(f)}
              >
                {folders
                  .filter((outer) => f.twice && outer.key === f.inside)
                  .map((outer) => (
                    <InTwiceNote key={outer.key} outer={outer} all={folders} />
                  ))}
                <OnlyInCloudNote
                  folder={f}
                  disabled={busy != null}
                  onDownload={() => setConfirmDownload(f)}
                  onStop={() => void setDownload(f.key, false)}
                />
              </ConnectorItemRow>
              {offersSubfolders(f) && (
                <div className="mt-1">
                  <button
                    type="button"
                    className="text-xs text-ink3 underline hover:text-ink"
                    onClick={() => setPickerKey((k) => (k === f.key ? null : f.key))}
                  >
                    {pickerKey === f.key ? say("Hide subfolders") : say("Choose subfolders")}
                    {f.exclude.length > 0
                      ? ` ${say("({n} excluded)", { n: f.exclude.length })}`
                      : ""}
                  </button>
                  {pickerKey === f.key && (
                    <LocalFolderExcludes folder={f} onSaved={() => void refresh()} />
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {listed?.length === 0 && !syncing && (
        <p className="mt-3 text-xs text-ink4">
          {say(
            "No folders tracked yet. A folder you add becomes searchable and appears in Documents.",
          )}
        </p>
      )}

      {/* An all-folders sweep is owed after this pass — one line, not a badge per row. Here the
          distinction matters more than it does for the cloud connectors: the watcher enqueues
          all-sweeps on its own when files change on disk, so badging each row would report work the
          user never asked for as though they had. */}
      {syncing && ds.queuedAll && (
        <p className="mt-3 text-xs text-ink4">
          {say("Every folder is queued for another pass once this one finishes.")}
        </p>
      )}

      {syncing && progress && (
        <SyncProgress
          startedAt={ds.startedAt}
          processed={progress.processed}
          total={progress.total}
          label={syncKey ? say("Indexing folder") : say("Indexing your folders")}
          sizeQuestion={say("Changed your mind?")}
          stopping={ds.stopping}
          confirmStop={ds.confirmStop}
          setConfirmStop={ds.setConfirmStop}
          onStop={ds.requestStop}
        />
      )}

      <div className="mt-3">
        {/* Gated on `busy` only, not `anyBusy` — you can add another folder while a sync runs. */}
        <Button
          variant={listed?.length === 0 ? "primary" : "secondary"}
          onClick={add}
          disabled={busy != null}
        >
          {busy === "add"
            ? say("Adding…")
            : folders.length === 0
              ? say("Add a folder")
              : say("Add another folder")}
        </Button>
      </div>

      {/* The report goes with the last folder: it is about files PM no longer watches. */}
      {!syncing && report && listed?.length !== 0 && (
        <SyncReport report={report} helpId="settings-local-report" onDismiss={ds.dismissReport} />
      )}

      {error && (
        <Callout as="p" className="mt-2">
          {error}
        </Callout>
      )}

      <ConfirmDialog
        open={confirmDownload != null}
        title={
          confirmDownload?.icloud
            ? say("Download files from iCloud?")
            : say("Download files from the cloud?")
        }
        confirmLabel={say("Download")}
        onConfirm={() => {
          const key = confirmDownload?.key;
          setConfirmDownload(null);
          if (key) void setDownload(key, true);
        }}
        onClose={() => setConfirmDownload(null)}
      >
        {confirmDownload &&
          say(
            "{cloudOnly}, {bytes} in all, will take up space on this computer. From then on PM also downloads new and changed files in this folder. You can stop that at any time, and once PM has read a file you can free its space again: it stays findable.",
            {
              cloudOnly: filesIn(confirmDownload.cloud_only),
              bytes: formatBytes(confirmDownload.cloud_only.bytes),
            },
          )}
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmRemove != null}
        title={say("Stop tracking this folder?")}
        danger
        confirmLabel={say("Stop tracking")}
        onConfirm={() => {
          const key = confirmRemove?.key;
          setConfirmRemove(null);
          if (key) void remove(key);
        }}
        onClose={() => setConfirmRemove(null)}
      >
        {sayWith(
          "PM stops watching <span>{label}</span> and won’t index its changes anymore. Its already-indexed items are kept and stay findable, but marked “source unreachable” — they are never deleted. {x}",
          {
            span: (c) => <span className="text-ink2">{c}</span>,
            label: confirmRemove?.label,
            x: confirmRemove && afterRemoving(confirmRemove, folders),
          },
        )}
      </ConfirmDialog>
    </div>
  );
}

/**
 * The per-folder subfolder picker: the whole folder is indexed, and unchecking a subfolder **excludes**
 * it (and its subtree). Reuses the shared {@link FolderPicker} with `rootIncluded` — local folders have
 * no "seed root" concept, so only excludes are ever produced. Saves auto (serialized, latest-wins) and
 * take effect on the folder's next **Sync** (already-indexed files under a newly-excluded folder go soft
 * then; the live watcher can't retroactively remove them).
 */
function LocalFolderExcludes({ folder, onSaved }: { folder: LocalFolder; onSaved: () => void }) {
  const [excluded, setExcluded] = useState<string[]>(folder.exclude);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveSeq = useRef(0);
  const saveChain = useRef<Promise<void>>(Promise.resolve());

  // A subfolder's id IS its root-relative path (what an exclude stores); `null` is the folder root.
  const loadChildren = useCallback(
    (parentId: string | null) =>
      listLocalSubfolders(folder.key, parentId).then((subs) =>
        subs.map((s) => ({ id: s.rel, name: s.name })),
      ),
    [folder.key],
  );

  const commit = (next: string[]) => {
    setExcluded(next);
    setError(null);
    setSaving(true);
    const seq = ++saveSeq.current;
    saveChain.current = saveChain.current
      .catch(() => {})
      .then(() => setLocalExcludes(folder.key, next))
      .then(() => {
        if (seq !== saveSeq.current) return; // a newer save owns the UI
        setSaving(false);
        onSaved();
      })
      .catch((e) => {
        if (seq !== saveSeq.current) return;
        setSaving(false);
        setError(String(e));
      });
  };

  return (
    <div className="mt-2">
      <FolderPicker
        loadChildren={loadChildren}
        selected={[]}
        excluded={excluded}
        rootIncluded
        onChange={(next) => commit(next.excluded)}
      />
      {error && <p className="mt-1 text-xs text-st-due">{error}</p>}
      <p className="mt-1 text-[0.6875rem] text-ink4">
        {excluded.length === 0
          ? saving
            ? `${say("Indexing the whole folder. · saving… — applied on this folder’s next")} `
            : `${say("Indexing the whole folder. — applied on this folder’s next")} `
          : saving
            ? `${say("{n} excluded · saving… — applied on this folder’s next", { n: excluded.length })} `
            : `${say("{n} excluded — applied on this folder’s next", { n: excluded.length })} `}
        <span className="text-ink3">{say("Sync")}</span>.
      </p>
    </div>
  );
}
