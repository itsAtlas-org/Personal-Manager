// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Calendar part of one Apple account's block: turn it on, pick its calendars (the same list
// Google's and Outlook's use), its editing switch, sync, remove. The switch is PM's alone: the
// app-specific password can change calendars already, so nothing is asked of Apple. What the account's
// state means: `unreachable` is Apple refusing the password (or PM having none), which a new
// app-specific password fixes; `error` is anything else, which never asks for one.

import type { Ref } from "react";
import type {
  AppleAccount,
  Calendar,
  CalendarAccount,
  EditingStatus,
  EventKind,
} from "../lib/types";
import { formatWhen } from "../lib/format";
import { CalendarPicks } from "./CalendarPicks";
import { Button, Explain, Skeleton } from "./ui";

export function AppleCalendarPart({
  apple,
  source,
  editing,
  unread,
  calendars,
  busy,
  syncing,
  contactsOffersReconnect,
  partRef,
  onTurnOn,
  onReconnect,
  onSync,
  onRemove,
  onEditing,
  onToggle,
  onToggleQuiet,
  onSetKind,
}: {
  /** The account's row; none when PM holds nothing but kept contact links for this Apple ID. */
  apple: AppleAccount | undefined;
  /** Its calendar account in the overview; undefined until that is read. */
  source: CalendarAccount | undefined;
  /** Whether PM may change its events. */
  editing: EditingStatus;
  /** Reading the calendars failed (the block around this one says why). */
  unread: boolean;
  calendars: Calendar[];
  busy: string | null;
  syncing: boolean;
  /** The Contacts part already shows Reconnect: one password, one button. */
  contactsOffersReconnect: boolean;
  /** The part itself, for focus to come back to after a calendar action. */
  partRef: Ref<HTMLDivElement>;
  onTurnOn: () => void;
  onReconnect: () => void;
  onSync: () => void;
  onRemove: () => void;
  onEditing: (on: boolean) => void;
  onToggle: (cal: Calendar, on: boolean) => void;
  onToggleQuiet: (cal: Calendar, on: boolean) => void;
  onSetKind: (cal: Calendar, kind: EventKind | null) => void;
}) {
  const anyBusy = busy != null;
  const signedOut = apple != null && (!apple.has_password || source?.state === "unreachable");
  return (
    <div
      ref={partRef}
      role="group"
      aria-label="Calendar"
      tabIndex={-1}
      className="mt-2"
      data-help="settings-apple-calendar"
    >
      <span className="text-sm text-ink2">Calendar</span>
      {!apple?.calendar ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-xs text-ink3">
            PM can show this account&rsquo;s iCloud calendars.
          </p>
          <Button size="sm" variant="secondary" disabled={anyBusy} onClick={onTurnOn}>
            Turn on Calendar
          </Button>
        </div>
      ) : (
        <>
          {signedOut && (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 flex-1 text-xs text-st-due">
                PM can&rsquo;t sign in to iCloud for your calendars. Reconnect with a new
                app-specific password. The events already here are kept.
              </p>
              {!contactsOffersReconnect && (
                <Button size="sm" variant="secondary" disabled={anyBusy} onClick={onReconnect}>
                  Reconnect
                </Button>
              )}
            </div>
          )}
          {!signedOut && source?.state === "error" && (
            <p className="mt-1 text-xs text-ink3">
              The last sync didn&rsquo;t finish. The events already here are kept, and the next sync
              tries again.
            </p>
          )}
          {source !== undefined ? (
            <CalendarPicks
              calendars={calendars}
              busy={anyBusy}
              onToggle={onToggle}
              onToggleQuiet={onToggleQuiet}
              onSetKind={onSetKind}
            />
          ) : (
            !unread && <Skeleton className="mt-1.5 h-7 w-full" />
          )}
          <div className="conn-row" data-help="settings-calendar-editing-apple">
            <div className="min-w-0 flex-1 basis-56">
              <span className="flex items-center gap-1 text-sm text-ink2">
                Editing
                <Explain title="What does editing do?">
                  <p>
                    With editing on, PM can create, change and delete events on this account&rsquo;s
                    calendars. Apple asks for nothing more: the app-specific password PM has can
                    change them already, so this switch is what keeps PM to reading.
                  </p>
                  <p>
                    Events with guests stay read-only, because Apple may email the guests about a
                    change. So do calendars you can only view.
                  </p>
                </Explain>
              </span>
              <p className="text-xs text-ink3">
                {editing === "on"
                  ? "PM can change this account’s events. Events with guests stay read-only."
                  : "Off. PM only reads this account’s calendars."}
              </p>
            </div>
            <Button
              size="sm"
              variant={editing === "on" ? "tertiary" : "secondary"}
              disabled={anyBusy}
              className="shrink-0"
              onClick={() => onEditing(editing !== "on")}
            >
              {editing === "on" ? "Turn off editing" : "Turn on editing"}
            </Button>
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-ink4">
              {source &&
                (source.last_synced_at
                  ? `Last synced ${formatWhen(source.last_synced_at)}`
                  : "Not synced yet")}
            </p>
            <span className="flex gap-1">
              <Button variant="tertiary" size="xs" disabled={anyBusy} onClick={onRemove}>
                Remove calendars
              </Button>
              {!signedOut && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={anyBusy || syncing}
                  onClick={onSync}
                >
                  {busy?.startsWith("calsync:") || syncing ? "Syncing…" : "Sync calendars"}
                </Button>
              )}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
