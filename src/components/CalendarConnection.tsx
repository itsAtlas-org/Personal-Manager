// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useKeepRead, useLastRead } from "../lib/kept";
import {
  calendarOverview,
  connectGoogleCalendarAccount,
  connectOutlookCalendar,
  disconnectGoogleCalendarAccount,
  disconnectOutlookCalendar,
  enableCalendarEditing,
  enableOutlookEditing,
  setCalendarEditingPaused,
  setOutlookEditingPaused,
  syncCalendar,
} from "../lib/ipc";
import { calendarApiDisabled } from "../lib/calendarApiDisabled";
import { CalendarPicks, calendarsOf, shownWords, useCalendarPicks } from "./CalendarPicks";
import type {
  Calendar,
  CalendarAccount,
  CalendarOverview,
  EditingStatus,
  EventKind,
  GoogleDisconnect,
} from "../lib/types";
import { editingTurnedOff } from "../lib/calendarEditing";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import { useDevMode } from "../lib/capabilities";
import { formatWhen } from "../lib/format";
import { MICROSOFT_APPS } from "../lib/providerPages";
import { syncItem, useSyncEnd, useSyncFailure, type SyncItem } from "../lib/syncQueue";
import { useBusyRun } from "../lib/useBusyRun";
import { SyncButton } from "./connectors/SyncButton";
import type { TileTone } from "./connectors/AccountCard";
import {
  AddByBrowser,
  PartBar,
  ServiceParts,
  SignInFirst,
  type AccountPart,
} from "./connectors/ServiceParts";
import { Button, Callout, ConfirmDialog, Explain } from "./ui";
import { newest, useConnectorSummary } from "./connectorSummary";
import { DevPanel } from "./dev/DevPanel";
import { GoogleGrantNote } from "./GoogleGrantNote";
import { GoogleOwnProjectConnect } from "./GoogleOwnProjectConnect";
import { say, sayCommas, sayCount, sayWith } from "../kit/lib/words";

/** The two OAuth calendar providers. Apple's calendars come through the Apple account block
 *  ({@link "./AppleCalendarPart"}), or a public link ({@link "./IcsFeedSubscription"}). */
type Provider = "google" | "microsoft";

const PROVIDER_META: Record<
  Provider,
  {
    /** The service title shown in the connector. */
    label: string;
    /** The provider name used in the "set up sign-in above" hint. */
    blurb: string;
    /** Add an account: one that is linked already is refused. */
    add: () => Promise<CalendarAccount>;
    /** Sign a linked account in again, for reading only. */
    reconnect: (email: string) => Promise<CalendarAccount>;
    /** Google names the features that kept its access alive; Microsoft has nothing to report. */
    disconnect: (email: string) => Promise<GoogleDisconnect | void>;
    /** What the disconnect confirmation says happens to the sign-in. */
    disconnectNote: string;
    /** Who asks for the permission to change events. */
    asks: string;
    /** The switch's own help. */
    editingHelp: string;
    enable: (email: string) => Promise<EditingStatus>;
    pause: (email: string, paused: boolean) => Promise<EditingStatus>;
    /** Said when the sign-in came back without that permission. */
    declined: (email: string) => string;
  }
> = {
  google: {
    label: "Google Calendar",
    blurb: say(
      "Shows your calendars in PM, using your own Google sign-in. They feed your agenda, schedule questions in chat, and “Due soon” when a one-off event is linked to a project or names it. PM only reads them unless you turn on editing for an account. You can connect more than one account, and each is independent.",
    ),
    add: () => connectGoogleCalendarAccount(undefined, undefined, undefined, true),
    reconnect: (email) =>
      connectGoogleCalendarAccount(undefined, undefined, undefined, undefined, email),
    disconnect: disconnectGoogleCalendarAccount,
    disconnectNote: say(
      "If Google Drive or backups still use this account, PM keeps Google's permission for them (and the account's own sign-in client, if it has one) and tells you so; if you turned on editing, that permission still covers changing this calendar's events. Otherwise PM also asks Google to remove its access.",
    ),
    asks: "Google",
    editingHelp: "settings-calendar-editing",
    enable: enableCalendarEditing,
    pause: setCalendarEditingPaused,
    declined: (email) =>
      say(
        "Google didn't give PM permission to change events (that box was left unticked), so {email} stays read-only.",
        { email },
      ),
  },
  microsoft: {
    label: say("Outlook Calendar"),
    blurb: say(
      "Shows your Microsoft 365 or Outlook calendars in PM. They feed your agenda, schedule questions in chat, and “Due soon” when a one-off event is linked to a project or names it. PM only reads them unless you turn on editing for an account. You can connect more than one account, and each is independent.",
    ),
    add: () => connectOutlookCalendar(true),
    reconnect: (email) => connectOutlookCalendar(undefined, email),
    disconnect: disconnectOutlookCalendar,
    disconnectNote: say(
      "Your saved credentials are kept, so you can reconnect without re-entering them.",
    ),
    asks: "Microsoft",
    editingHelp: "settings-calendar-editing-microsoft",
    enable: (email) => enableOutlookEditing(email),
    pause: setOutlookEditingPaused,
    declined: (email) =>
      say(
        "Microsoft didn't give PM permission to change events, so {email} stays read-only. A work or school account may need its administrator to allow it.",
        { email },
      ),
  },
};

/**
 * **Calendar connection** (OAuth) — the per-provider account + calendar manager under the
 * Connectors tab's Google / Microsoft groups. Google Calendar and Outlook are near-identical (the only
 * differences are the commands and a few labels), so one provider-parameterised component serves both rather than two duplicated files.
 *
 * The shared, provider-level BYO OAuth client is set up once at the group level (see
 * {@link "./ConnectorsSettings"}). Once it's configured, this offers Connect → browser, a per-account
 * calendar picker, Sync, and Disconnect. **Multi-account:** connect several accounts of the same
 * provider; each is independent. `refreshSignal` is bumped by the parent group when the shared client
 * is saved/cleared, so this refetches `calendar_overview`.
 *
 * Google only: `grantOutcome` / `onGrantOutcome` lift the "PM kept its access because…" note to the
 * Google group, which Calendar and Drive share — a later action in EITHER section must replace it, or
 * one section keeps a note the other's disconnect has made untrue.
 */
export function CalendarConnection({
  provider,
  refreshSignal = 0,
  grantOutcome = null,
  onGrantOutcome,
}: {
  provider: Provider;
  refreshSignal?: number;
  grantOutcome?: GoogleGrantOutcome | null;
  onGrantOutcome?: (outcome: GoogleGrantOutcome | null) => void;
}) {
  const meta = PROVIDER_META[provider];
  const { devMode } = useDevMode();
  const [overview, setOverview] = useState<CalendarOverview | null>(useLastRead("calendars", null));
  useKeepRead("calendars", overview);
  const { busy, error: ownError, setError, run: runBusy } = useBusyRun();
  const [note, setNote] = useState<string | null>(null);
  const [confirmEmail, setConfirmEmail] = useState<string | null>(null);

  // Returns what it read, so an action can compare it with what was on screen before.
  const refresh = useCallback(async (): Promise<CalendarOverview | null> => {
    try {
      const fresh = await calendarOverview();
      setOverview(fresh);
      return fresh;
    } catch (e) {
      setError(String(e));
      return null;
    }
    // setError is a stable useState setter (via useBusyRun) — listed to satisfy exhaustive-deps.
  }, [setError]);

  // Refetch on mount, and whenever the parent group reports the shared client changed.
  useEffect(() => {
    void refresh();
  }, [refresh, refreshSignal]);

  // Each action starts with a clean note line (the shared latch already clears the error).
  function run(label: string, fn: () => Promise<void>) {
    setNote(null);
    onGrantOutcome?.(null);
    return runBusy(label, fn);
  }

  const configured =
    provider === "google"
      ? (overview?.google_client_configured ?? false)
      : (overview?.microsoft_client_configured ?? false);
  const accounts = (overview?.accounts ?? []).filter((a) => a.provider === provider);
  const calendarsFor = (sourceId: string) => calendarsOf(overview, sourceId);

  // Post-connect: refresh the account list, kick a first sync, and report the count. Shared by the
  // normal connect and the own-project (Advanced-Protection) connect path below.
  const afterConnect = async () => {
    // The own-project path calls this directly, outside `run`, so it clears the grant note itself.
    onGrantOutcome?.(null);
    const editingBefore = overview?.editing ?? {};
    const fresh = await refresh();
    const n = await syncCalendar().catch(() => 0);
    // Connecting again asks for reading only, which turns editing off on that account. Say so,
    // or editing would just quietly be gone.
    const turnedOff = editingTurnedOff(editingBefore, fresh?.editing ?? {})
      .map((id) => fresh?.accounts.find((a) => a.id === id)?.email)
      .filter((e): e is string => e != null);
    setNote(
      turnedOff.length > 0
        ? sayCount(
            n,
            "Connected. Synced {n} event. Editing is now off for {join}, because connecting again only asks {asks} for reading. Turn it back on under the account.",
            "Connected. Synced {n} events. Editing is now off for {join}, because connecting again only asks {asks} for reading. Turn it back on under the account.",
            { join: sayCommas(turnedOff), asks: meta.asks },
          )
        : sayCount(n, "Connected. Synced {n} event.", "Connected. Synced {n} events."),
    );
    await refresh();
  };

  const connect = () =>
    run("connect", async () => {
      await meta.add();
      await afterConnect();
    });

  // An account that could change events is asked for that again too, or it would come back read-only.
  const reconnect = (email: string, editing: EditingStatus) =>
    run(`reconnect:${email}`, async () => {
      if (editing === "off") {
        await meta.reconnect(email);
        await afterConnect();
        return;
      }
      const allowed = (await meta.enable(email)) === "on";
      if (allowed && editing === "paused") await meta.pause(email, true);
      // Microsoft's answer without that permission isn't kept: ask for reading alone.
      if (!allowed && provider === "microsoft") await meta.reconnect(email);
      await afterConnect();
      if (!allowed) setNote(meta.declined(email));
    });

  const disconnect = (email: string) =>
    run("disconnect", async () => {
      const out = await meta.disconnect(email);
      if (out) {
        // The backend knows whether the kept grant still covers changing events: editing turned off
        // in PM (or by a read-only reconnect) leaves Google's grant as it was.
        onGrantOutcome?.({
          service: "calendar",
          email,
          keptFor: out.kept_for,
          calendarWrite: out.calendar_write,
          contactsWrite: out.contacts_write,
        });
      }
      await refresh();
    });

  // Google asks for both permissions; leaving "change events" unticked keeps the account read-only.
  // The busy label names the account, so only its own button says it is waiting.
  const enableEditing = (email: string) =>
    run(`editing:${email}`, async () => {
      const status = await meta.enable(email);
      setNote(
        status === "on" ? say("Editing is on for {email}.", { email }) : meta.declined(email),
      );
      await refresh();
    });

  // Microsoft asks for calendars others share with the account on its own.
  const enableShared = (email: string) =>
    run(`shared:${email}`, async () => {
      await enableOutlookEditing(email, true);
      setNote(say("PM can now change the calendars shared with {email} too.", { email }));
      await refresh();
    });

  // Switching off is PM's alone: the service keeps the permission, so switching back needs no sign-in.
  const pauseEditing = (email: string, paused: boolean) =>
    run(`pause:${email}`, async () => {
      await meta.pause(email, paused);
      await refresh();
    });

  const { syncing, toggle, toggleQuiet, setKind } = useCalendarPicks({
    setOverview,
    refresh,
    run,
    setError,
    setNote,
  });

  // "Sync now" goes through the queue, which reads each account by itself.
  useSyncEnd("calendar", () => void refresh());
  const failure = useSyncFailure(
    "calendar",
    accounts.map((a) => a.id),
  );
  const error = ownError ?? failure;
  const syncOf = (a: CalendarAccount) =>
    configured ? syncItem("calendar", a.id, `${meta.label} (${a.email ?? a.label})`) : undefined;

  // A connected Google account can still 403 because the Calendar API isn't enabled in the user's
  // Cloud project — surface that as an actionable enable-link rather than a raw wall of text.
  const apiDisabled = provider === "google" ? calendarApiDisabled(error) : null;

  const needs = [
    !configured && accounts.length > 0
      ? say("The sign-in was cleared, so calendars can’t sync")
      : null,
    accounts.some((a) => a.state === "unreachable")
      ? say("A calendar account is unreachable")
      : null,
    accounts.some((a) => a.state === "error") ? say("A calendar sync didn’t finish") : null,
    accounts.some((a) => overview?.editing[a.id] === "needs_consent")
      ? say("Calendar editing needs {asks}’s permission again", { asks: meta.asks })
      : null,
    error ? say("Calendar has an error") : null,
  ].filter(Boolean);
  useConnectorSummary(
    `${provider}-calendar`,
    overview == null && !error
      ? null
      : {
          names: accounts.map((a) => a.email ?? a.label),
          attention: needs.join(". ") || null,
          // This row's own accounts: `overview.last_sync` can be another source's.
          lastSync: newest(accounts.map((a) => a.last_synced_at)),
          syncing,
          syncs: accounts.flatMap((a) => syncOf(a) ?? []),
        },
  );

  const company = provider === "google" ? "Google" : "Microsoft";
  const editingOf = (a: CalendarAccount) => overview?.editing[a.id] ?? "off";
  /** How an account stands, in the few words its tile has room for. */
  const tile = (a: CalendarAccount): { status: string; tone: TileTone } =>
    !configured
      ? { status: say("Can’t sync"), tone: "attention" }
      : a.state !== "ok"
        ? {
            status: a.state === "error" ? say("Sync didn’t finish") : say("Unreachable"),
            tone: "attention",
          }
        : editingOf(a) === "needs_consent"
          ? { status: say("Needs permission"), tone: "attention" }
          : syncing
            ? { status: say("Syncing…"), tone: "busy" }
            : { status: shownWords(calendarsFor(a.id)), tone: "ok" };

  const parts: AccountPart[] | null =
    overview === null
      ? error
        ? []
        : null
      : accounts.map((a) => ({
          account: a.email ?? a.label,
          ...tile(a),
          sync: syncOf(a),
          body: (
            <AccountBlock
              account={a}
              calendars={calendarsFor(a.id)}
              configured={configured}
              busy={busy != null}
              syncing={syncing}
              sync={syncOf(a)}
              company={company}
              reconnecting={busy === `reconnect:${a.email}`}
              onReconnect={(email) => void reconnect(email, editingOf(a))}
              onToggle={toggle}
              onToggleQuiet={toggleQuiet}
              onSetKind={setKind}
              onDisconnect={() => setConfirmEmail(a.email)}
            >
              {configured && a.email != null && (
                <EditingControl
                  email={a.email}
                  asks={meta.asks}
                  help={meta.editingHelp}
                  status={editingOf(a)}
                  busy={busy}
                  onEnable={enableEditing}
                  onPause={pauseEditing}
                />
              )}
              {configured &&
                a.email != null &&
                editingOf(a) === "on" &&
                calendarsFor(a.id).some((c) => c.access_role === "sharedWriter") && (
                  <SharedControl email={a.email} busy={busy} onEnable={enableShared} />
                )}
            </AccountBlock>
          ),
        }));

  return (
    <div data-help={`settings-calendar-${provider}`}>
      <ServiceParts
        service="calendar"
        title={meta.label}
        about={{
          title: say("What does {label} do?", { label: meta.label }),
          body: (
            <>
              <p>{meta.blurb}</p>
              {/* Microsoft has no revocation a program can ask for (Google has), so disconnecting can
                  only forget the local token: the person removes PM's access on its page (L-3). */}
              {provider === "microsoft" && (
                <p>
                  {say(
                    "Disconnecting only forgets PM’s access on this device, because Microsoft doesn’t let an app remove its own. To remove it fully, manage app access at",
                  )}{" "}
                  <a
                    href={MICROSOFT_APPS.personal}
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:text-ink2"
                  >
                    {say("account.live.com")}
                  </a>
                  .
                </p>
              )}
            </>
          ),
        }}
        parts={parts}
        add={(account) =>
          !configured ? (
            <SignInFirst company={company} to={say("connect your calendar")} />
          ) : (
            <>
              <AddByBrowser
                account={account}
                company={company}
                label={
                  accounts.length === 0 || account !== null
                    ? say("Connect {label}", { label: meta.label })
                    : say("Add another account")
                }
                waiting={busy === "connect"}
                disabled={busy != null}
                onAdd={() => void connect()}
              >
                <p className="text-xs text-ink3">
                  {say(
                    "See this account’s calendars in PM. PM only reads them, until you turn on editing.",
                  )}
                </p>
              </AddByBrowser>
              {provider === "google" && (
                <GoogleOwnProjectConnect
                  service="calendar"
                  working={accounts.flatMap((a) => (a.state !== "unreachable" && a.email) || [])}
                  disabled={busy != null}
                  onConnected={afterConnect}
                />
              )}
            </>
          )
        }
        notes={
          <>
            {note && <p className="mt-2 text-xs text-st-quick">{note}</p>}
            {provider === "google" && (
              <GoogleGrantNote
                outcome={grantOutcome?.service === "calendar" ? grantOutcome : null}
              />
            )}
            {error &&
              (apiDisabled ? (
                <Callout className="mt-2">
                  <p>
                    {sayWith(
                      "Your Google account is connected, but the <span>Google Calendar API</span> isn't enabled in your Google Cloud project yet.",
                      { span: (c) => <span className="font-medium">{c}</span> },
                    )}
                  </p>
                  <p className="mt-1">
                    <a
                      href={apiDisabled.enableUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-accent-text underline hover:brightness-110"
                    >
                      {say("Enable the Google Calendar API")}
                    </a>{" "}
                    {say("(with your project selected), give it a minute, then Sync again.")}
                  </p>
                </Callout>
              ) : (
                <Callout as="p" className="mt-2">
                  {error}
                </Callout>
              ))}
          </>
        }
        foot={
          devMode &&
          overview && (
            <DevPanel
              title={say("Calendar sync state ({provider})", { provider })}
              helpId="dev-calendar"
              subtitle={say(
                "Connected accounts + per-source state. No tokens or feed URLs (keychain-only) are ever shown.",
              )}
              className="mt-4"
            >
              <div className="grid grid-cols-1 gap-x-6 gap-y-1 font-mono text-[0.6875rem] text-ink4 sm:grid-cols-2">
                <span>
                  {sayWith("accounts: <span>{n}</span>", {
                    span: (c) => <span className="text-ink3">{c}</span>,
                    n: accounts.length,
                  })}
                </span>
                <span>
                  {say("calendars:")}{" "}
                  <span className="text-ink3">
                    {accounts.reduce((n, a) => n + calendarsFor(a.id).length, 0)}
                  </span>
                </span>
                <span>
                  {say("selected:")}{" "}
                  <span className="text-ink3">
                    {accounts.reduce(
                      (n, a) => n + calendarsFor(a.id).filter((c) => c.selected).length,
                      0,
                    )}
                  </span>
                </span>
                <span>
                  {sayWith("last_sync: <span>{x}</span>", {
                    span: (c) => <span className="text-ink3">{c}</span>,
                    x: overview.last_sync ?? say("never"),
                  })}
                </span>
                {accounts.map((a) => (
                  <span key={a.id}>
                    {a.email}: <span className="text-ink3">{a.state}</span>
                  </span>
                ))}
              </div>
            </DevPanel>
          )
        }
      />

      <ConfirmDialog
        open={confirmEmail != null}
        title={say("Disconnect this {label} account?", { label: meta.label })}
        danger
        confirmLabel={say("Disconnect")}
        onConfirm={() => {
          const email = confirmEmail;
          setConfirmEmail(null);
          if (email) void disconnect(email);
        }}
        onClose={() => setConfirmEmail(null)}
      >
        {say("This signs out of that account and clears its mirrored events. {disconnectNote}", {
          disconnectNote: meta.disconnectNote,
        })}
      </ConfirmDialog>
    </div>
  );
}

/** One connected account's calendars (which to sync), and what to do with the account. */
function AccountBlock({
  account,
  calendars,
  configured,
  busy,
  syncing,
  onToggle,
  onToggleQuiet,
  onSetKind,
  sync,
  company,
  reconnecting,
  onReconnect,
  onDisconnect,
  children,
}: {
  account: CalendarAccount;
  calendars: Calendar[];
  /** The sign-in it came through is still set up. */
  configured: boolean;
  busy: boolean;
  syncing: boolean;
  onToggle: (cals: readonly Calendar[], on: boolean) => void;
  onToggleQuiet: (cals: readonly Calendar[], on: boolean) => void;
  onSetKind: (cal: Calendar, kind: EventKind | null) => void;
  sync: SyncItem | undefined;
  /** Google or Microsoft, whose page signs the account in again. */
  company: string;
  reconnecting: boolean;
  onReconnect: (email: string) => void;
  onDisconnect: () => void;
  children?: ReactNode;
}) {
  // 'error' means the sync RAN but couldn't see the whole calendar (a page-capped fetch, or an ICS
  // body cut mid-event). Nothing was removed from the mirror and the account is perfectly reachable,
  // so the shared "unreachable" wording would be an outright lie — mirrors CloudDriveConnection.
  const partial = account.state === "error";
  const unreachable = account.state !== "ok";
  const { email } = account;
  return (
    <>
      <PartBar
        status={
          configured &&
          (account.last_synced_at
            ? say("Last synced {lastSyncedAt}", {
                lastSyncedAt: formatWhen(account.last_synced_at),
              })
            : say("Not synced yet"))
        }
      >
        {configured && account.state === "unreachable" && email != null && (
          <Button
            size="sm"
            disabled={busy}
            aria-label={say("Reconnect {address}", { address: email })}
            onClick={() => onReconnect(email)}
          >
            {reconnecting ? say("Waiting for {company}…", { company }) : say("Reconnect")}
          </Button>
        )}
        {sync && <SyncButton item={sync} syncing={syncing} disabled={busy} />}
        <Button
          variant="tertiary"
          size="sm"
          onClick={onDisconnect}
          disabled={busy || account.email == null}
          className="hover:text-st-due"
        >
          {say("Disconnect")}
        </Button>
      </PartBar>
      {/* An account left from a sign-in that has since been cleared (an older PM cleared the Microsoft
          client without removing Outlook calendars) can't sync, and still has to be removable.
          Disconnect needs no client. */}
      {!configured ? (
        <p className="mt-1 text-xs text-ink3">
          {say(
            "This account was connected with a sign-in that has since been cleared, so it can’t sync. Disconnect it here, or set the sign-in up again.",
          )}
        </p>
      ) : (
        <>
          {unreachable && (
            <p className="mt-1 text-xs text-ink3">
              <span className="text-st-due">
                <span aria-hidden>! </span>
                {partial ? say("sync didn’t finish") : say("unreachable")}
              </span>
              {partial &&
                `. ${say("The last sync didn’t reach the end of this calendar. Nothing was removed, and the next sync picks up the rest.")}`}
            </p>
          )}
          <div className="conn-body">
            <CalendarPicks
              calendars={calendars}
              busy={busy}
              onToggle={onToggle}
              onToggleQuiet={onToggleQuiet}
              onSetKind={onSetKind}
            />
            {children}
          </div>
        </>
      )}
    </>
  );
}

/** Calendars somebody else lets an Outlook account change take a permission of their own (#1490). Shown
 *  while the account has one and PM doesn't have that. */
function SharedControl({
  email,
  busy,
  onEnable,
}: {
  email: string;
  busy: string | null;
  onEnable: (email: string) => void;
}) {
  return (
    <div className="conn-row" data-help="settings-calendar-editing-microsoft">
      <div className="min-w-0 flex-1 basis-56">
        <span className="text-sm text-ink2">{say("Calendars shared with you")}</span>
        <p className="text-xs text-ink3">
          {say(
            "You may change these in Outlook, but PM only reads them. Microsoft asks for that permission separately.",
          )}
        </p>
      </div>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy != null}
        className="shrink-0"
        onClick={() => onEnable(email)}
      >
        {busy === `shared:${email}`
          ? say("Waiting for {asks}…", { asks: "Microsoft" })
          : say("Turn on editing…")}
      </Button>
    </div>
  );
}

/** What each editing status says in a line, and in full behind the ?, and the one action it offers.
 *  `asks`: Google or Microsoft. */
const editingCopy = (
  asks: string,
): Record<
  EditingStatus,
  { short: string; text: string; action: string; enable: boolean; paused?: boolean }
> => ({
  off: {
    short:
      asks === "Google"
        ? say(
            "PM only reads these calendars. Google asks you to allow two things: leave both ticked.",
          )
        : say(
            "PM only reads these calendars. Microsoft asks you to allow editing, and a work or school account may need its administrator’s yes.",
          ),
    text:
      asks === "Google"
        ? say(
            "Read-only. Turn on editing to create, change and delete this account’s events from PM. Google asks you to allow two things: leave both ticked.",
          )
        : say(
            "Read-only. Turn on editing to create, change and delete this account’s events from PM. Microsoft asks you to allow it, and a work or school account may need its administrator’s yes.",
          ),
    action: say("Turn on editing…"),
    enable: true,
  },
  on: {
    short:
      asks === "Google"
        ? say("PM can add, change and delete events.")
        : say(
            "PM can add, change and delete events. Outlook emails guests about every change to a meeting.",
          ),
    text:
      asks === "Google"
        ? say(
            "Editing on: PM can create events on this account’s calendars, change, move and delete the events you can edit there, and reply to invitations or remove them.",
          )
        : say(
            "Editing on: PM can create events on this account’s calendars, change, move and delete the events you can edit there, and reply to invitations or remove them. Outlook emails guests about every change to a meeting.",
          ),
    action: say("Turn off editing"),
    enable: false,
    paused: true,
  },
  paused: {
    short: say("Off in PM. Turning it back on asks for no sign-in."),
    text: say(
      "Editing is off in PM. {asks} still allows it, so turning it back on doesn’t ask you to sign in.",
      { asks },
    ),
    action: say("Turn editing back on"),
    enable: false,
    paused: false,
  },
  needs_consent: {
    short: say("{asks} no longer lets PM change events.", { asks }),
    text: say(
      "Editing is turned on, but {asks} no longer gives PM permission to change this account’s events.",
      { asks },
    ),
    action: say("Ask {asks} again…", { asks }),
    enable: true,
  },
});

/** One account's editing switch (#884). Off until the user turns it on through Google's or
 *  Microsoft's consent; once on, switching it off and back is PM's alone, with no sign-in. */
function EditingControl({
  email,
  asks,
  help,
  status,
  busy,
  onEnable,
  onPause,
}: {
  email: string;
  asks: string;
  help: string;
  status: EditingStatus;
  busy: string | null;
  onEnable: (email: string) => void;
  onPause: (email: string, paused: boolean) => void;
}) {
  const copy = editingCopy(asks)[status];
  return (
    <div className="conn-row" data-help={help}>
      <div className="min-w-0 flex-1 basis-56">
        <span className="flex items-center gap-1 text-sm text-ink2">
          {say("Editing")}
          <Explain title={say("What does editing do?")}>
            <p>{copy.text}</p>
          </Explain>
        </span>
        <p className={`text-xs ${status === "needs_consent" ? "text-st-due" : "text-ink3"}`}>
          {copy.short}
        </p>
      </div>
      <Button
        size="sm"
        variant={copy.enable ? "secondary" : "tertiary"}
        disabled={busy != null}
        className="shrink-0"
        onClick={() => (copy.enable ? onEnable(email) : onPause(email, copy.paused ?? false))}
      >
        {busy === `editing:${email}` ? say("Waiting for {asks}…", { asks }) : copy.action}
      </Button>
    </div>
  );
}
