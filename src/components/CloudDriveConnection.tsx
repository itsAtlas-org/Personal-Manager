// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { useKeepRead, useLastRead } from "../lib/kept";
import {
  connectDrive,
  connectOneDrive,
  disconnectDrive,
  disconnectOneDrive,
  driveStatus,
  driveSyncStatus,
  oneDriveStatus,
  oneDriveSyncStatus,
  onDriveSync,
  onOneDriveSync,
  reindexDrive,
  reindexOneDrive,
  stopDriveSync,
  stopOneDriveSync,
  syncDrive,
  syncOneDrive,
} from "../lib/ipc";
import type {
  DriveAccount,
  DriveStatus,
  DriveSyncState,
  GoogleDisconnect,
  OneDriveAccount,
  OneDriveStatus,
  OneDriveSyncState,
  SyncEvent,
} from "../lib/types";
import { syncItem } from "../lib/syncQueue";
import { useQueuedSync } from "../lib/useQueuedSync";
import { formatWhen, formatNumber } from "../lib/format";
import type { TileTone } from "./connectors/AccountCard";
import {
  AddByBrowser,
  ServiceParts,
  SignInFirst,
  type AccountPart,
} from "./connectors/ServiceParts";
import { Button, Callout, Collapsible, ConfirmDialog } from "./ui";
import { newest, useConnectorSummary } from "./connectorSummary";
import { SyncProgress } from "./SyncProgress";
import { SyncReport } from "./SyncReport";
import { ConnectorItemRow } from "./ConnectorItemRow";
import { SharedDrivesManager } from "./DriveSharedDrives";
import { DriveCopies } from "./DriveCopies";
import { OneDriveFolders } from "./OneDriveFolders";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import { PartedDocuments, useParting } from "./PartedDocuments";
import { GoogleGrantNote } from "./GoogleGrantNote";
import { GoogleOwnProjectConnect } from "./GoogleOwnProjectConnect";
import { say, sayCount, sayWith } from "../kit/lib/words";

/** Microsoft's app-access management page. Microsoft has no programmatic token revocation (unlike
 *  Google's RFC-7009 revoke), so disconnecting only forgets the local token — fully removing PM's
 *  access is done by the user here (L-3). */
const MICROSOFT_APPS_URL = "https://account.live.com/consent/Manage";

/** The two OAuth cloud-drive providers. Google Drive and OneDrive are near-identical index-only
 *  connectors — one provider-parameterised component serves both (the Calendar-connector pattern). */
type CloudProvider = "google" | "microsoft";

interface CloudDriveMeta {
  /** The service title shown in the connector. */
  title: string;
  /** The connector's help-anchor stem (`settings-drive` / `settings-onedrive`); the first-sync banner
   *  and post-sync report append `-firstsync` / `-report`. */
  help: string;
  /** The provider name in the connect button's "Waiting for …" state. */
  signInName: string;
  /** The noun in the not-configured hint ("connect a **Drive** account"). */
  accountNoun: string;
  connectLabel: string;
  disconnectTitle: string;
  /** What becomes of the files PM indexed, in the dialog that asks. */
  disconnectFiles: string;
  /** The scope collapsible's title ("Shared drives & scope" / "Folders & scope"). */
  scopeTitle: string;
  /** The all-accounts progress-bar caption. */
  indexingAll: string;
  /** The "first sync indexes your **entire Drive**" noun phrase. */
  firstSyncWhole: string;
  blurb: ReactNode;
  /** The line over the connect button. */
  addHint: string;
  needsFirstSync: ReactNode;
  status: () => Promise<DriveStatus | OneDriveStatus>;
  /** Add an account: one that is linked already is refused. */
  add: () => Promise<unknown>;
  /** Sign a linked account in again. */
  reconnect: (email: string) => Promise<unknown>;
  /** Google names the features that kept its access alive; Microsoft has nothing to report. */
  disconnect: (email: string) => Promise<GoogleDisconnect | void>;
  sync: (target: string | null) => Promise<unknown>;
  /** Re-index ONE account from scratch — forget its delta cursor, then sync. */
  reindex: (email: string) => Promise<unknown>;
  stop: () => Promise<unknown>;
  subscribe: (cb: (ev: SyncEvent) => void) => Promise<UnlistenFn>;
  syncStatus: () => Promise<DriveSyncState | OneDriveSyncState>;
  /** The per-account scope picker (shared drives for Google, folder tree for OneDrive). */
  scopePicker: (email: string, onSaved: () => void) => ReactNode;
  /** PM reads files there that others shared with the account. */
  shared: boolean;
  /** Google only: show the "Reconnect for Sheets" nudge on accounts without the Sheets scope. */
  sheets: boolean;
  /** Google only: offer the Advanced-Protection own-project connect path. */
  ownProject: boolean;
}

const CLOUD_DRIVE_META: Record<CloudProvider, CloudDriveMeta> = {
  google: {
    title: "Google Drive",
    help: "settings-drive",
    signInName: "Google",
    accountNoun: say("Drive"),
    connectLabel: say("Connect Google Drive"),
    disconnectTitle: say("Disconnect this Google Drive account?"),
    disconnectFiles: say(
      "PM forgets this account and deletes everything it indexed from it: what it searches, the summaries, and which project you filed each file in. Your files in Google Drive stay as they are. So does a file PM also reads from another account or folder, or one you imported in full. PM’s copies of this account’s files go too. If you connect the account again, PM indexes its files from the start, as new ones.",
    ),
    scopeTitle: say("Shared drives & scope"),
    indexingAll: say("Indexing your Drive"),
    firstSyncWhole: "entire Drive",
    blurb: (
      <>
        {sayWith(
          "Lets PM search your Drive files, read-only. PM keeps a searchable pointer and a short summary of each, as much of its text as you choose in Settings, under Search, and an encrypted copy of the files you open, which you can change under <b3>Copies on this computer</b3>. When you ask about a file, PM reads it in Drive and gives the matching parts to the AI you chat with. An account indexes your <b>My Drive</b> by default. Open its scope to add <b2>shared drives</b2> (by folder, unless you choose otherwise).",
          {
            b: (c) => <strong>{c}</strong>,
            b2: (c) => <strong>{c}</strong>,
            b3: (c) => <strong>{c}</strong>,
          },
        )}
      </>
    ),
    addHint: say(
      "Search your Drive files from PM. It only reads them, and the files stay in Drive.",
    ),
    needsFirstSync: (
      <>
        {sayWith(
          "<span>Choose what to index first.</span> By default that is your whole <b>My Drive</b>; narrow or add to it under <span2>Shared drives & scope</span2>. Then press <span3>Sync now</span3>. The first sync can take a while; later ones only fetch what changed.",
          {
            span: (c) => <span className="text-ink2">{c}</span>,
            b: (c) => <strong>{c}</strong>,
            span2: (c) => <span className="text-ink2">{c}</span>,
            span3: (c) => <span className="text-ink2">{c}</span>,
          },
        )}
      </>
    ),
    status: driveStatus,
    add: () => connectDrive(undefined, undefined, undefined, true),
    reconnect: (email) => connectDrive(undefined, undefined, undefined, undefined, email),
    disconnect: disconnectDrive,
    sync: syncDrive,
    reindex: reindexDrive,
    stop: stopDriveSync,
    subscribe: onDriveSync,
    syncStatus: driveSyncStatus,
    scopePicker: (email, onSaved) => <SharedDrivesManager email={email} onSaved={onSaved} />,
    shared: true,
    sheets: true,
    ownProject: true,
  },
  microsoft: {
    title: "OneDrive",
    help: "settings-onedrive",
    signInName: "Microsoft",
    accountNoun: "OneDrive",
    connectLabel: say("Connect OneDrive"),
    disconnectTitle: say("Disconnect this OneDrive account?"),
    disconnectFiles: say(
      "This disconnects the account. What PM indexed stays and can be found, marked “source unreachable” until you connect the account again. PM’s copies of the files on this computer are deleted. Your files in OneDrive stay as they are.",
    ),
    scopeTitle: say("Folders & scope"),
    indexingAll: say("Indexing your OneDrive"),
    firstSyncWhole: "entire OneDrive",
    blurb: (
      <>
        {sayWith(
          "Lets PM search your OneDrive files, read-only. PM keeps a searchable pointer and a short summary of each, as much of its text as you choose in Settings, under Search, and an encrypted copy of the files you open, which you can change under <b3>Copies on this computer</b3>. When you ask about a file, PM reads it there and gives the matching parts to the AI you chat with. An account indexes your whole OneDrive by default. Open its scope to index only the <b>folders you choose</b>.",
          {
            b: (c) => <strong>{c}</strong>,
            b3: (c) => <strong>{c}</strong>,
          },
        )}
      </>
    ),
    addHint: say(
      "Search your OneDrive files from PM. It only reads them, and the files stay in OneDrive.",
    ),
    needsFirstSync: (
      <>
        {sayWith(
          "<span>Choose what to index first.</span> By default that is your whole <b>OneDrive</b>; narrow it under <span2>Folders & scope</span2>. Then press <span3>Sync now</span3>. The first sync can take a while; later ones only fetch what changed.",
          {
            span: (c) => <span className="text-ink2">{c}</span>,
            b: (c) => <strong>{c}</strong>,
            span2: (c) => <span className="text-ink2">{c}</span>,
            span3: (c) => <span className="text-ink2">{c}</span>,
          },
        )}
      </>
    ),
    status: oneDriveStatus,
    add: () => connectOneDrive(true),
    reconnect: (email) => connectOneDrive(undefined, email),
    disconnect: disconnectOneDrive,
    sync: syncOneDrive,
    reindex: reindexOneDrive,
    stop: stopOneDriveSync,
    subscribe: onOneDriveSync,
    syncStatus: oneDriveSyncStatus,
    scopePicker: (email, onSaved) => <OneDriveFolders email={email} onSaved={onSaved} />,
    shared: false,
    sheets: false,
    ownProject: false,
  },
};

/** An account's copies, looked up only once somebody opens the fold. */
function CopiesFold({ account, meta }: { account: string; meta: CloudDriveMeta }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      className="mt-2"
      open={open}
      onOpenChange={setOpen}
      title={<span className="text-xs text-ink3">{say("Copies on this computer")}</span>}
    >
      {open && (
        <DriveCopies
          account={account}
          place={meta.title}
          company={meta.signInName}
          shared={meta.shared}
        />
      )}
    </Collapsible>
  );
}

/**
 * **Cloud-drive connection** (Google Drive / OneDrive — read-only, index-only) under the Connectors
 * tab's Google / Microsoft groups. The two providers run the identical detached, single-flighted,
 * stop-able index-only sync (owned by {@link useDetachedSync}) and share the same account list, progress,
 * report, and stop UI; they differ only in a handful of labels and three affordances carried in
 * {@link CLOUD_DRIVE_META}: the per-account scope picker (shared drives vs folders), the Google-only
 * "Reconnect for Sheets" nudge, and the Google-only own-project (Advanced-Protection) connect path.
 *
 * The shared BYO OAuth client is set up once at the provider level (see {@link "./ConnectorsSettings"});
 * this component connects one or more accounts once that client is configured. Each connected account is
 * independent — its own sign-in, sync cursor, and indexed items. `refreshSignal` is bumped by the parent
 * group when the shared client is saved/cleared, so this refetches its status. `provider` is fixed for
 * the component's lifetime (the two groups render two separate instances).
 *
 * Google only: `grantOutcome` / `onGrantOutcome` lift the "PM kept its access because…" note to the
 * Google group (see {@link "./CalendarConnection"}); every action here clears it.
 */
export function CloudDriveConnection({
  provider,
  refreshSignal = 0,
  grantOutcome = null,
  onGrantOutcome,
}: {
  provider: CloudProvider;
  refreshSignal?: number;
  grantOutcome?: GoogleGrantOutcome | null;
  onGrantOutcome?: (outcome: GoogleGrantOutcome | null) => void;
}) {
  const meta = CLOUD_DRIVE_META[provider];
  const [status, setStatus] = useState<DriveStatus | OneDriveStatus | null>(
    useLastRead(`drive.${provider}`, null),
  );
  useKeepRead(`drive.${provider}`, status);
  const [confirmEmail, setConfirmEmail] = useState<string | null>(null);
  // The account awaiting a "re-index everything?" confirmation. Its own state, not folded into
  // `confirmEmail`: the two dialogs say opposite things (one forgets an account, the other re-reads
  // it) and sharing one slot is how a confirm ends up firing the wrong action.
  const [confirmReindex, setConfirmReindex] = useState<string | null>(null);

  // The list refetch is called from the sync hook's "finished" event; a ref breaks the definition
  // cycle (the hook needs onSettled, `refresh` needs the hook's setError).
  const refreshRef = useRef<() => void>(() => {});
  const accounts: (DriveAccount | OneDriveAccount)[] = status?.accounts ?? [];
  const service = provider === "google" ? "drive" : "onedrive";
  const nameOf = (email: string) => `${meta.title} (${email})`;
  const ds = useQueuedSync<DriveSyncState | OneDriveSyncState>(
    service,
    nameOf,
    accounts.map((a) => a.email),
    {
      subscribe: meta.subscribe,
      fetchStatus: meta.syncStatus,
      targetOf: (s) => s.account,
      start: meta.sync,
      stop: meta.stop,
      onSettled: () => refreshRef.current(),
    },
  );
  const { busy, error, setError, target: syncTarget, queued, report, progress } = ds;
  // PM looks at every Drive when it starts, also when there is none: nothing to show then.
  const syncing = ds.syncing && status?.accounts.length !== 0;
  // Every action starts by clearing the group's grant note: a reconnect, a sync or a Sheets re-grant
  // makes "Disconnected …" stale.
  const runAction = (label: string, fn: () => Promise<void>) => {
    onGrantOutcome?.(null);
    return ds.run(label, fn);
  };
  const syncAction = (...args: Parameters<typeof ds.sync>) => {
    onGrantOutcome?.(null);
    return ds.sync(...args);
  };

  const refresh = useCallback(async () => {
    try {
      setStatus(await meta.status());
    } catch (e) {
      setError(String(e));
    }
  }, [meta, setError]);
  useEffect(() => {
    refreshRef.current = () => void refresh();
  }, [refresh]);

  // Refetch on mount, and whenever the parent group reports the shared client changed.
  useEffect(() => {
    void refresh();
  }, [refresh, refreshSignal]);

  const connect = () =>
    runAction("connect", async () => {
      await meta.add();
      await refresh();
      // No auto-sync: the account lands "not synced yet" so you can choose its scope first and then
      // start indexing yourself with "Sync now". The post-connect banner below points at that step.
    });

  const reconnect = (email: string) =>
    runAction(`reconnect:${email}`, async () => {
      await meta.reconnect(email);
      await refresh();
    });

  const parting = useParting(accounts.find((a) => a.email === confirmEmail)?.id ?? null);
  const disconnect = (email: string, settle: () => Promise<void>) =>
    runAction("disconnect", async () => {
      const out = await meta.disconnect(email);
      if (out) {
        onGrantOutcome?.({
          service: "drive",
          email,
          keptFor: out.kept_for,
          contactsWrite: out.contacts_write,
        });
      }
      try {
        await settle();
      } finally {
        await refresh();
      }
    });

  // Re-index one account from scratch. Routed through `ds.sync` with its own starter so it takes the
  // same optimistic paint as "Sync now" — the bar, the row's "Syncing…" and the disabled controls
  // appear on the click, not minutes later when the backend finishes listing the account and emits
  // `counted`. That gap was the whole defect: the confirm dialog warns the walk takes a while, then
  // the screen showed nothing had happened, so the obvious move was to press it again — which the
  // backend refuses with "A sync is already running", under a connector that still looked idle.
  // Still not `ds.run`: that sets `busy` and disables the whole connector for what is a detached
  // sync, not a short blocking action.
  const reindex = (email: string) => {
    syncAction(email, () => meta.reindex(email));
  };

  const configured = status?.oauth_client_configured ?? false;
  // One that was never synced waits until the person has chosen what to index.
  const syncOf = (a: DriveAccount | OneDriveAccount) =>
    configured && a.last_synced_at ? syncItem(service, a.email, nameOf(a.email)) : undefined;
  const anyBusy = busy != null || syncing;
  // The "first sync is slow" banner only makes sense while a *first* sync runs — the account being
  // indexed has never synced (a freshly-added account; an all-accounts follow-up counts if any is still
  // unsynced). It clears when indexing finishes and returns when a new account is added.
  const syncingAccount = accounts.find((a) => a.email === syncTarget);
  const firstSync =
    syncing &&
    (syncingAccount ? !syncingAccount.last_synced_at : accounts.some((a) => !a.last_synced_at));
  // A reachable account connected but never indexed — its scope chooser auto-expands and the banner
  // below nudges the user to pick a scope and press "Sync now" (we no longer auto-sync on connect).
  const needsFirstSync = !syncing && accounts.some((a) => a.state === "ok" && !a.last_synced_at);

  const needs = [
    accounts.some((a) => a.state !== "ok")
      ? say("A {title} sync failed", { title: meta.title })
      : null,
    meta.sheets && accounts.some((a) => "has_sheets_scope" in a && !a.has_sheets_scope)
      ? say("Reconnect Drive to read Sheets")
      : null,
    needsFirstSync ? say("Choose what to index, then sync {title}", { title: meta.title }) : null,
    error ? say("{title} has an error", { title: meta.title }) : null,
  ].filter(Boolean);
  useConnectorSummary(
    `${provider}-drive`,
    status == null && !error
      ? null
      : {
          names: accounts.map((a) => a.email),
          attention: needs.join(". ") || null,
          lastSync: newest(accounts.map((a) => a.last_synced_at)),
          syncing,
          syncs: accounts.flatMap((a) => syncOf(a) ?? []),
        },
  );

  /** How an account stands, in the few words its tile has room for. */
  const tile = (a: DriveAccount | OneDriveAccount): { status: string; tone: TileTone } =>
    syncTarget === a.email || (syncing && syncTarget === null)
      ? { status: say("Indexing…"), tone: "busy" }
      : a.state !== "ok"
        ? {
            status: a.state === "error" ? say("Sync failed") : say("Unreachable"),
            tone: "attention",
          }
        : !a.last_synced_at
          ? { status: say("Choose what to index"), tone: "attention" }
          : meta.sheets && "has_sheets_scope" in a && !a.has_sheets_scope
            ? { status: say("Reconnect for Sheets"), tone: "attention" }
            : {
                status: sayCount(a.indexed, "{indexed} file", "{indexed} files", {
                  indexed: formatNumber(a.indexed),
                }),
                tone: "ok",
              };

  const parts: AccountPart[] | null =
    status === null
      ? error
        ? []
        : null
      : accounts.map((a) => ({
          account: a.email,
          ...tile(a),
          sync: syncOf(a),
          body: (
            <>
              {a.state === "ok" && !a.last_synced_at && !syncing && (
                <div className="conn-hint" data-help={`${meta.help}-firstsync`}>
                  {meta.needsFirstSync}
                </div>
              )}
              <ConnectorItemRow
                reachable={a.state === "ok"}
                // The only non-'ok' state the Drive connector ever writes is 'error', which means
                // "a sync didn't finish, cursor held, retry next pass" — NOT that the account is
                // gone. The default badge called that "unreachable", so one failed file out of
                // ten thousand painted the whole account dead.
                badgeLabel={a.state === "error" ? say("sync failed") : say("unreachable")}
                detail={
                  a.state === "error" ? (
                    <p className="mt-0.5 text-xs text-ink4">
                      {say(
                        "The last sync didn’t finish. Press Sync now to retry, or narrow what it covers below.",
                      )}
                    </p>
                  ) : undefined
                }
                meta={
                  <>
                    {a.last_synced_at
                      ? say("{indexed} indexed · synced {lastSyncedAt}", {
                          indexed: a.indexed,
                          lastSyncedAt: formatWhen(a.last_synced_at),
                        })
                      : say("{indexed} indexed · not synced yet", { indexed: a.indexed })}
                  </>
                }
                syncingThis={syncTarget === a.email}
                queued={queued.has(a.email)}
                // Sync stays clickable for accounts *not* currently syncing, so you can queue one
                // mid-index; only the syncing row and in-flight connect/disconnect block it.
                syncDisabled={syncTarget === a.email || queued.has(a.email) || busy != null}
                onSync={() => syncAction(a.email)}
                onReindex={() => setConfirmReindex(a.email)}
                // Any sync in flight, not just this row's: the backend refuses a re-index while
                // one is running, because that pass ends by writing a fresh cursor and would
                // undo the clear. The control must say the same thing the command would.
                reindexDisabled={syncing || busy != null}
                reindexBlockedReason={
                  syncing
                    ? say("Available once the current sync finishes.")
                    : say("Available once the current action finishes.")
                }
                lead={
                  configured &&
                  a.state !== "ok" && (
                    <Button
                      size="sm"
                      variant="tertiary"
                      disabled={busy != null}
                      aria-label={say("Reconnect {address}", { address: a.email })}
                      onClick={() => void reconnect(a.email)}
                    >
                      {busy === `reconnect:${a.email}`
                        ? say("Waiting for {company}…", { company: meta.signInName })
                        : say("Reconnect")}
                    </Button>
                  )
                }
                actionLabel={say("Disconnect")}
                actionDisabled={anyBusy}
                onAction={() => setConfirmEmail(a.email)}
              >
                {meta.sheets && "has_sheets_scope" in a && !a.has_sheets_scope && (
                  // A tinted callout, not a grey line with a tertiary button after it. This
                  // appears once the first index has finished, on a settings page nobody has a
                  // reason to revisit — so on the one visit where it IS on screen it has to read
                  // as something to act on. The same condition puts a dot on the Connectors tab
                  // and the sidebar's Settings row, so it can be found at all.
                  <Callout
                    tone="info"
                    body="ink"
                    className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-ink2">
                        {say("Spreadsheets are indexed by name only")}
                      </p>
                      <p className="mt-0.5 text-xs text-ink3">
                        {say(
                          "This account was connected before PM could read Sheets, and Google can’t add a permission to an old sign-in, so it needs one reconnect. Nothing is re-indexed or lost.",
                        )}
                      </p>
                    </div>
                    {/* Reconnect re-runs consent, which requests the Sheets scope and unions it onto
                        the existing Drive grant. Signing in as another account is refused. */}
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void reconnect(a.email)}
                      disabled={anyBusy}
                      className="shrink-0"
                    >
                      {say("Reconnect for Sheets")}
                    </Button>
                  </Callout>
                )}
              </ConnectorItemRow>
              {/* Not gated on `state === "ok"`. Hiding the scope picker the moment a sync
                  half-failed took away the one control that narrows scope away from whatever is
                  failing, and only a fully clean sync or a disconnect/reconnect brought it back.
                  CalendarConnection keeps its picker visible when not ok; Drive was the outlier. */}
              <Collapsible
                className="mt-2"
                defaultOpen={!a.last_synced_at}
                title={<span className="text-xs text-ink3">{meta.scopeTitle}</span>}
              >
                {meta.scopePicker(a.email, () => void refresh())}
              </Collapsible>
              <CopiesFold account={a.id} meta={meta} />
            </>
          ),
        }));

  return (
    <div data-help={meta.help}>
      <ServiceParts
        service="drive"
        title={meta.title}
        about={{
          title: say("How {title} works", { title: meta.title }),
          body: <p>{meta.blurb}</p>,
        }}
        parts={parts}
        add={(account) =>
          !configured ? (
            <SignInFirst
              company={meta.signInName}
              to={say("connect a {accountNoun} account", { accountNoun: meta.accountNoun })}
            />
          ) : (
            <>
              {/* Gated on `busy` only, not `anyBusy`: adding another account stays available while a
                  sync runs, so you can connect one you forgot mid-index. */}
              <AddByBrowser
                account={account}
                company={meta.signInName}
                label={
                  accounts.length === 0 || account !== null
                    ? meta.connectLabel
                    : say("Add another account")
                }
                waiting={busy === "connect"}
                disabled={busy != null}
                onAdd={() => void connect()}
              >
                <p className="text-xs text-ink3">{meta.addHint}</p>
              </AddByBrowser>
              {meta.ownProject && (
                <GoogleOwnProjectConnect
                  service="drive"
                  working={accounts.flatMap((a) => (a.state === "ok" ? a.email : []))}
                  disabled={busy != null}
                  onConnected={() => {
                    onGrantOutcome?.(null);
                    return refresh();
                  }}
                />
              )}
            </>
          )
        }
        notes={
          <>
            {/* An all-accounts sweep is owed after this pass. It belongs to no single row, and the
                backend CLEARS the specific accounts when an all-request subsumes them, which the
                15-minute poller does routinely, so it reads as one line rather than a badge on every
                row. Without it, a user who queued one account mid-sync and came back would see nothing
                at all, since the account they named is no longer what the queue holds. */}
            {syncing && ds.queuedAll && (
              <p className="mt-3 text-xs text-ink4">
                {say("Every account is queued for another pass once this one finishes.")}
              </p>
            )}
            {syncing && progress && (
              <SyncProgress
                startedAt={ds.startedAt}
                processed={progress.processed}
                total={progress.total}
                label={syncTarget ? say("Indexing {syncTarget}", { syncTarget }) : meta.indexingAll}
                stopping={ds.stopping}
                confirmStop={ds.confirmStop}
                setConfirmStop={ds.setConfirmStop}
                onStop={ds.requestStop}
              />
            )}
            {/* Only while a first sync runs. */}
            {firstSync && (
              <div className="conn-hint" data-help={`${meta.help}-firstsync`}>
                {sayWith(
                  "The <span>first sync indexes your {firstSyncWhole}</span>. It can take a while and use bandwidth. Later syncs only fetch what changed.",
                  {
                    span: (c) => <span className="text-ink2">{c}</span>,
                    firstSyncWhole: meta.firstSyncWhole,
                  },
                )}
              </div>
            )}
            {/* The report goes with the last account, as a local folder's does with the last folder. */}
            {!syncing && report && status?.accounts.length !== 0 && (
              <SyncReport
                report={report}
                helpId={`${meta.help}-report`}
                onDismiss={ds.dismissReport}
              />
            )}
            {error && (
              <Callout as="p" className="mt-2">
                {error}
              </Callout>
            )}
            {provider === "google" && (
              <GoogleGrantNote outcome={grantOutcome?.service === "drive" ? grantOutcome : null} />
            )}
          </>
        }
      />

      <ConfirmDialog
        open={confirmReindex != null}
        title={say("Re-index this {accountNoun} account?", { accountNoun: meta.accountNoun })}
        confirmLabel={say("Re-index everything")}
        onConfirm={() => {
          const email = confirmReindex;
          setConfirmReindex(null);
          if (email) reindex(email);
        }}
        onClose={() => setConfirmReindex(null)}
      >
        <p>
          {say(
            "PM will read every file in this account’s scope again, instead of asking {signInName} what has changed since last time. On a large account that takes a while and uses bandwidth.",
            { signInName: meta.signInName },
          )}
        </p>
        {/* What it does NOT do matters as much as what it does — "re-index" reads like "start over",
            and someone with a filed library needs to know their work is safe before pressing it. */}
        <p className="mt-2">
          {say(
            "Nothing is deleted and nothing you have filed is lost. Files PM already has are recognised and left alone, so this is mostly listing requests rather than re-downloading your documents.",
          )}
        </p>
        <p className="mt-2">
          {say(
            "Worth doing when a file’s details look out of date, or you suspect the account and PM have drifted apart — a change feed only reports what it noticed at the time.",
          )}
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmEmail != null}
        title={meta.disconnectTitle}
        danger
        confirmLabel={
          parting.choice === "delete" ? say("Disconnect and delete") : say("Disconnect")
        }
        confirmDisabled={parting.looking}
        onConfirm={() => {
          const email = confirmEmail;
          setConfirmEmail(null);
          if (email) void disconnect(email, parting.settle);
        }}
        onClose={() => setConfirmEmail(null)}
      >
        <p>{meta.disconnectFiles}</p>
        {/* Google revokes an app's access to the whole account, so PM only asks it to when nothing
            else in PM uses the account; the note after the disconnect names what kept it. Backups
            sign in through this same account's Drive sign-in, so that is kept for them too. */}
        {provider === "google" && (
          <p className="mt-2">
            {say(
              "If Google Calendar or backups still use this account, PM keeps Google’s permission (and the sign-in they need) for them and tells you so. Otherwise PM also asks Google to remove its access.",
            )}
          </p>
        )}
        {/* Microsoft alone can't be revoked from inside the app, so PM disconnecting is only half
            the job. This caveat lives here rather than in the connector's SectionInfo: it's the one
            moment it's actionable, and a fold would have made it the only copy — the help registry
            doesn't carry it. */}
        {provider === "microsoft" && (
          <p className="mt-2">
            {say(
              "Microsoft can’t revoke an app’s access from within the app, so PM forgets it here but Microsoft still lists it. To finish removing it, manage app access at",
            )}{" "}
            <a
              href={MICROSOFT_APPS_URL}
              target="_blank"
              rel="noreferrer"
              className="underline hover:text-ink2"
            >
              {say("account.live.com")}
            </a>
            .
          </p>
        )}
        <PartedDocuments of={parting} place={meta.title} />
      </ConfirmDialog>
    </div>
  );
}
