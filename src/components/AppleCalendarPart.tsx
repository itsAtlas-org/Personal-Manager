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
import type { SyncItem } from "../lib/syncQueue";
import { CalendarPicks } from "./CalendarPicks";
import { PartBar } from "./connectors/ServiceParts";
import { SyncButton } from "./connectors/SyncButton";
import { Button, Explain, Skeleton } from "./ui";
import { say } from "../kit/lib/words";

export function AppleCalendarPart({
  untitled = false,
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
  sync,
  onRemove,
  onEditing,
  onToggle,
  onToggleQuiet,
  onSetKind,
}: {
  /** The page around it says what it is. */
  untitled?: boolean;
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
  /** Its "Sync now", once the account is read. */
  sync: SyncItem | undefined;
  onRemove: () => void;
  onEditing: (on: boolean) => void;
  onToggle: (cals: readonly Calendar[], on: boolean) => void;
  onToggleQuiet: (cals: readonly Calendar[], on: boolean) => void;
  onSetKind: (cal: Calendar, kind: EventKind | null) => void;
}) {
  const anyBusy = busy != null;
  const signedOut = apple != null && (!apple.has_password || source?.state === "unreachable");
  return (
    <div
      ref={partRef}
      role="group"
      aria-label={say("Calendar")}
      tabIndex={-1}
      className="conn-part"
      data-help="settings-apple-calendar"
    >
      {!untitled && <h4 className="text-sm font-semibold text-ink">{say("Calendar")}</h4>}
      {!apple?.calendar ? (
        <PartBar status={say("PM can show this account’s iCloud calendars.")}>
          <Button size="sm" variant="secondary" disabled={anyBusy} onClick={onTurnOn}>
            {say("Turn on Calendar")}
          </Button>
        </PartBar>
      ) : (
        <>
          <PartBar
            status={
              signedOut ? (
                <span className="text-st-due">
                  {say(
                    "PM can’t sign in to iCloud for your calendars. Reconnect with a new app-specific password. The events already here are kept.",
                  )}
                </span>
              ) : (
                source &&
                (source.last_synced_at
                  ? say("Last synced {lastSyncedAt}", {
                      lastSyncedAt: formatWhen(source.last_synced_at),
                    })
                  : say("Not synced yet"))
              )
            }
          >
            {signedOut
              ? !contactsOffersReconnect && (
                  <Button size="sm" variant="secondary" disabled={anyBusy} onClick={onReconnect}>
                    {say("Reconnect")}
                  </Button>
                )
              : sync && <SyncButton item={sync} syncing={syncing} disabled={anyBusy} />}
            <Button
              variant="tertiary"
              size="sm"
              disabled={anyBusy}
              onClick={onRemove}
              className="hover:text-st-due"
            >
              {say("Remove calendars")}
            </Button>
          </PartBar>
          {!signedOut && source?.state === "error" && (
            <p className="mt-1 text-xs text-ink3">
              {say(
                "The last sync didn’t finish. The events already here are kept, and the next sync tries again.",
              )}
            </p>
          )}
          <div className="conn-body">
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
                  {say("Editing")}
                  <Explain title={say("What does editing do?")}>
                    <p>
                      {say(
                        "With editing on, PM can create, change and delete events on this account’s calendars. Apple asks for nothing more: the app-specific password PM has can change them already, so this switch is what keeps PM to reading.",
                      )}
                    </p>
                    <p>
                      {say(
                        "Events with guests stay read-only, because Apple may email the guests about a change. So do calendars you can only view.",
                      )}
                    </p>
                  </Explain>
                </span>
                <p className="text-xs text-ink3">
                  {editing === "on"
                    ? say("PM can change this account’s events. Events with guests stay read-only.")
                    : say("Off. PM only reads this account’s calendars.")}
                </p>
              </div>
              <Button
                size="sm"
                variant={editing === "on" ? "tertiary" : "secondary"}
                disabled={anyBusy}
                className="shrink-0"
                onClick={() => onEditing(editing !== "on")}
              >
                {editing === "on" ? say("Turn off editing") : say("Turn on editing")}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
