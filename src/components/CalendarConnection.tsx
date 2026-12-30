// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";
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
import { CalendarPicks, calendarsOf, useCalendarPicks } from "./CalendarPicks";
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
import { useBusyRun } from "../lib/useBusyRun";
import { Button, Callout, ConfirmDialog, Explain, Skeleton } from "./ui";
import { newest, useConnectorSummary } from "./connectorSummary";
import { DevPanel } from "./dev/DevPanel";
import { GoogleGrantNote } from "./GoogleGrantNote";
import { GoogleOwnProjectConnect } from "./GoogleOwnProjectConnect";

/** Microsoft's app-access management page. Microsoft has no programmatic token revocation (unlike
 *  Google's RFC-7009 revoke), so disconnecting can only forget the local token — fully removing PM's
 *  access is done by the user here (L-3). */
const MICROSOFT_APPS_URL = "https://account.live.com/consent/Manage";

/** The two OAuth calendar providers. Apple's calendars come through the Apple account block
 *  ({@link "./AppleCalendarPart"}), or a public link ({@link "./IcsFeedSubscription"}). */
type Provider = "google" | "microsoft";

const PROVIDER_META: Record<
  Provider,
  {
    /** The service title shown in the connector. */
    label: string;
    /** The provider name used in the "set up sign-in above" hint. */
    sign_in: string;
    blurb: string;
    connect: () => Promise<CalendarAccount>;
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
    sign_in: "Google sign-in",
    blurb:
      "Shows your calendars in PM, using your own Google sign-in. They feed your agenda, schedule questions in chat, and “Due soon” when a one-off event is linked to a project or names it. PM only reads them unless you turn on editing for an account. You can connect more than one account, and each is independent.",
    connect: connectGoogleCalendarAccount,
    disconnect: disconnectGoogleCalendarAccount,
    disconnectNote:
      "If Google Drive or backups still use this account, PM keeps Google's permission for them (and the account's own sign-in client, if it has one) and tells you so; if you turned on editing, that permission still covers changing this calendar's events. Otherwise PM also asks Google to remove its access.",
    asks: "Google",
    editingHelp: "settings-calendar-editing",
    enable: enableCalendarEditing,
    pause: setCalendarEditingPaused,
    declined: (email) =>
      `Google didn't give PM permission to change events (that box was left unticked), so ${email} stays read-only.`,
  },
  microsoft: {
    label: "Outlook Calendar",
    sign_in: "Microsoft sign-in",
    blurb:
      "Shows your Microsoft 365 or Outlook calendars in PM. They feed your agenda, schedule questions in chat, and “Due soon” when a one-off event is linked to a project or names it. PM only reads them unless you turn on editing for an account. You can connect more than one account, and each is independent.",
    connect: connectOutlookCalendar,
    disconnect: disconnectOutlookCalendar,
    disconnectNote:
      "Your saved credentials are kept, so you can reconnect without re-entering them.",
    asks: "Microsoft",
    editingHelp: "settings-calendar-editing-microsoft",
    enable: enableOutlookEditing,
    pause: setOutlookEditingPaused,
    declined: (email) =>
      `Microsoft didn't give PM permission to change events, so ${email} stays read-only. A work or school account may need its administrator to allow it.`,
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
  const [overview, setOverview] = useState<CalendarOverview | null>(null);
  const { busy, error, setError, run: runBusy } = useBusyRun();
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
      `Connected. Synced ${n} event${n === 1 ? "" : "s"}.` +
        (turnedOff.length > 0
          ? ` Editing is now off for ${turnedOff.join(", ")}, because connecting again only asks ${meta.asks} for reading. Turn it back on under the account.`
          : ""),
    );
    await refresh();
  };

  const connect = () =>
    run("connect", async () => {
      await meta.connect();
      await afterConnect();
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
      setNote(status === "on" ? `Editing is on for ${email}.` : meta.declined(email));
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

  const sync = () =>
    run("sync", async () => {
      const n = await syncCalendar();
      setNote(`Synced ${n} event${n === 1 ? "" : "s"}.`);
      await refresh();
    });

  // A connected Google account can still 403 because the Calendar API isn't enabled in the user's
  // Cloud project — surface that as an actionable enable-link rather than a raw wall of text.
  const apiDisabled = provider === "google" ? calendarApiDisabled(error) : null;

  const needs = [
    !configured && accounts.length > 0 ? "The sign-in was cleared, so calendars can’t sync" : null,
    accounts.some((a) => a.state === "unreachable") ? "A calendar account is unreachable" : null,
    accounts.some((a) => a.state === "error") ? "A calendar sync didn’t finish" : null,
    accounts.some((a) => overview?.editing[a.id] === "needs_consent")
      ? `Calendar editing needs ${meta.asks}’s permission again`
      : null,
    error ? "Calendar has an error" : null,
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
          syncing: busy === "sync" || syncing,
        },
  );

  return (
    <div data-help={`settings-calendar-${provider}`}>
      <div className="flex items-center gap-1">
        <h4 className="text-sm font-semibold text-ink">{meta.label}</h4>
        <Explain title={`What does ${meta.label} do?`}>
          <p>{meta.blurb}</p>
        </Explain>
      </div>

      {!configured && (
        <p className="mt-2 text-xs text-ink4">
          Set up <span className="text-ink2">{meta.sign_in}</span> above to connect your calendar.
        </p>
      )}
      {/* Accounts left from a sign-in that has since been cleared (an older PM cleared the Microsoft
          client without removing Outlook calendars): they can't sync, and with the list hidden behind
          `configured` there was no way to remove them. Disconnect needs no client. */}
      {!configured && accounts.length > 0 && (
        <>
          <p className="mt-2 text-xs text-ink3">
            These accounts were connected with a sign-in that has since been cleared, so they
            can&rsquo;t sync. Disconnect them here, or set the sign-in up again above.
          </p>
          <ul className="mt-2 divide-y divide-rule">
            {accounts.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2 py-2">
                <span className="truncate text-xs text-ink2">{a.email ?? a.label}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setConfirmEmail(a.email)}
                  disabled={busy != null || a.email == null}
                >
                  Disconnect
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}

      {configured && (
        <>
          {overview == null ? (
            <div className="mt-3 flex flex-col gap-1.5">
              {Array.from({ length: 2 }).map((_, i) => (
                <Skeleton key={i} className="h-7 w-full" />
              ))}
            </div>
          ) : accounts.length === 0 ? (
            <p className="mt-3 text-xs text-ink4">
              Connect your <strong>main</strong> account first: it heads the list. You can add more
              later.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-rule">
              {accounts.map((a) => (
                <li key={a.id} className="py-2">
                  <AccountBlock
                    account={a}
                    calendars={calendarsFor(a.id)}
                    busy={busy != null}
                    onToggle={toggle}
                    onToggleQuiet={toggleQuiet}
                    onSetKind={setKind}
                    onDisconnect={() => setConfirmEmail(a.email)}
                  />
                  {a.email != null && (
                    <EditingControl
                      email={a.email}
                      asks={meta.asks}
                      help={meta.editingHelp}
                      status={overview.editing[a.id] ?? "off"}
                      busy={busy}
                      onEnable={enableEditing}
                      onPause={pauseEditing}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="mt-3 flex items-center justify-between gap-2">
            <p className="text-xs text-ink4">
              {overview?.last_sync
                ? `Last synced ${formatWhen(overview.last_sync)}`
                : "Not synced yet"}
            </p>
            {accounts.length > 0 && (
              <Button size="sm" onClick={sync} disabled={busy != null || syncing}>
                {busy === "sync" || syncing ? "Syncing…" : "Sync now"}
              </Button>
            )}
          </div>

          <div className="mt-2">
            <Button
              variant={accounts.length === 0 ? "primary" : "secondary"}
              onClick={connect}
              disabled={busy != null}
            >
              {busy === "connect"
                ? `Waiting for ${meta.sign_in.split(" ")[0]}…`
                : accounts.length === 0
                  ? `Connect ${meta.label}`
                  : "Add another account"}
            </Button>
            {provider === "google" && (
              <GoogleOwnProjectConnect
                service="calendar"
                disabled={busy != null}
                onConnected={afterConnect}
              />
            )}
          </div>
        </>
      )}

      {note && <p className="mt-2 text-xs text-st-quick">{note}</p>}
      {provider === "google" && (
        <GoogleGrantNote outcome={grantOutcome?.service === "calendar" ? grantOutcome : null} />
      )}
      {provider === "microsoft" && (
        <p className="mt-2 text-xs text-ink4">
          Disconnecting only forgets PM&rsquo;s access on this device, because Microsoft
          doesn&rsquo;t let an app remove its own. To remove it fully, manage app access at{" "}
          <a
            href={MICROSOFT_APPS_URL}
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-ink2"
          >
            account.live.com
          </a>
          .
        </p>
      )}
      {error &&
        (apiDisabled ? (
          <Callout className="mt-2">
            <p>
              Your Google account is connected, but the{" "}
              <span className="font-medium">Google Calendar API</span> isn&apos;t enabled in your
              Google Cloud project yet.
            </p>
            <p className="mt-1">
              <a
                href={apiDisabled.enableUrl}
                target="_blank"
                rel="noreferrer"
                className="text-accent-text underline hover:brightness-110"
              >
                Enable the Google Calendar API
              </a>{" "}
              (with your project selected), give it a minute, then Sync again.
            </p>
          </Callout>
        ) : (
          <Callout as="p" className="mt-2">
            {error}
          </Callout>
        ))}

      {devMode && overview && (
        <DevPanel
          title={`Calendar sync state (${provider})`}
          helpId="dev-calendar"
          subtitle="Connected accounts + per-source state. No tokens or feed URLs (keychain-only) are ever shown."
          className="mt-4"
        >
          <div className="grid grid-cols-1 gap-x-6 gap-y-1 font-mono text-[0.6875rem] text-ink4 sm:grid-cols-2">
            <span>
              accounts: <span className="text-ink3">{accounts.length}</span>
            </span>
            <span>
              calendars:{" "}
              <span className="text-ink3">
                {accounts.reduce((n, a) => n + calendarsFor(a.id).length, 0)}
              </span>
            </span>
            <span>
              selected:{" "}
              <span className="text-ink3">
                {accounts.reduce(
                  (n, a) => n + calendarsFor(a.id).filter((c) => c.selected).length,
                  0,
                )}
              </span>
            </span>
            <span>
              last_sync: <span className="text-ink3">{overview.last_sync ?? "never"}</span>
            </span>
            {accounts.map((a) => (
              <span key={a.id}>
                {a.email}: <span className="text-ink3">{a.state}</span>
              </span>
            ))}
          </div>
        </DevPanel>
      )}

      <ConfirmDialog
        open={confirmEmail != null}
        title={`Disconnect this ${meta.label} account?`}
        danger
        confirmLabel="Disconnect"
        onConfirm={() => {
          const email = confirmEmail;
          setConfirmEmail(null);
          if (email) void disconnect(email);
        }}
        onClose={() => setConfirmEmail(null)}
      >
        This signs out of that account and clears its mirrored events. {meta.disconnectNote}
      </ConfirmDialog>
    </div>
  );
}

/** One connected account: its email + reachability dot, a Disconnect, and the per-account calendar
 *  picker (which calendars to sync). */
function AccountBlock({
  account,
  calendars,
  busy,
  onToggle,
  onToggleQuiet,
  onSetKind,
  onDisconnect,
}: {
  account: CalendarAccount;
  calendars: Calendar[];
  busy: boolean;
  onToggle: (cal: Calendar, on: boolean) => void;
  onToggleQuiet: (cal: Calendar, on: boolean) => void;
  onSetKind: (cal: Calendar, kind: EventKind | null) => void;
  onDisconnect: () => void;
}) {
  // 'error' means the sync RAN but couldn't see the whole calendar (a page-capped fetch, or an ICS
  // body cut mid-event). Nothing was removed from the mirror and the account is perfectly reachable,
  // so the shared "unreachable" wording would be an outright lie — mirrors CloudDriveConnection.
  const partial = account.state === "error";
  const unreachable = account.state !== "ok";
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm text-ink">{account.email ?? account.label}</span>
          {unreachable ? (
            <span className="shrink-0 text-xs text-st-due">
              <span aria-hidden>! </span>
              {partial ? "sync didn’t finish" : "unreachable"}
            </span>
          ) : (
            <span aria-hidden className="shrink-0 text-xs text-st-quick">
              ✓
            </span>
          )}
        </div>
        <Button
          variant="tertiary"
          size="sm"
          onClick={onDisconnect}
          disabled={busy}
          className="shrink-0 hover:text-st-due"
        >
          Disconnect
        </Button>
      </div>
      {partial && (
        <p className="mt-0.5 text-xs text-ink4">
          The last sync didn&rsquo;t reach the end of this calendar. Nothing was removed, and the
          next sync picks up the rest.
        </p>
      )}
      <CalendarPicks
        calendars={calendars}
        busy={busy}
        onToggle={onToggle}
        onToggleQuiet={onToggleQuiet}
        onSetKind={onSetKind}
      />
    </div>
  );
}

/** What each editing status says, and the one action it offers. `asks`: Google or Microsoft. */
const editingCopy = (
  asks: string,
): Record<EditingStatus, { text: string; action: string; enable: boolean; paused?: boolean }> => ({
  off: {
    text: `Read-only. Turn on editing to create, change and delete this account’s events from PM. ${
      asks === "Google"
        ? "Google asks you to allow two things: leave both ticked."
        : "Microsoft asks you to allow it, and a work or school account may need its administrator’s yes."
    }`,
    action: "Turn on editing…",
    enable: true,
  },
  on: {
    text: `Editing on: PM can create events on this account’s calendars, change, move and delete the events you can edit there, and reply to invitations or remove them.${
      asks === "Google" ? "" : " Outlook emails guests about every change to a meeting."
    }`,
    action: "Turn off editing",
    enable: false,
    paused: true,
  },
  paused: {
    text: `Editing is off in PM. ${asks} still allows it, so turning it back on doesn’t ask you to sign in.`,
    action: "Turn editing back on",
    enable: false,
    paused: false,
  },
  needs_consent: {
    text: `Editing is turned on, but ${asks} no longer gives PM permission to change this account’s events.`,
    action: `Ask ${asks} again…`,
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
    <div className="mt-1.5 flex items-start justify-between gap-2" data-help={help}>
      <p className={`min-w-0 text-xs ${status === "on" ? "text-ink3" : "text-ink4"}`}>
        {copy.text}
      </p>
      <Button
        size="sm"
        variant={copy.enable ? "secondary" : "tertiary"}
        disabled={busy != null}
        className="shrink-0"
        onClick={() => (copy.enable ? onEnable(email) : onPause(email, copy.paused ?? false))}
      >
        {busy === `editing:${email}` ? `Waiting for ${asks}…` : copy.action}
      </Button>
    </div>
  );
}
