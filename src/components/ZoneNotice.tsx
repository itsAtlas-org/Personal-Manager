// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";
import {
  MISMATCH_DISMISSED_KEY,
  mismatchKey,
  readMismatchDismissed,
  writeMismatchDismissed,
  zoneNoticeText,
} from "../lib/timeZoneMode";
import { useOptionalUserTime } from "../theme";
import { Button, Callout, IconButton } from "./ui";

/**
 * One line, on the Calendar and Focus tabs, when the zones PM works in disagree (#1172): a Manual time
 * zone that keeps different clocks from this computer's (PM's "today" follows one, the calendar's
 * times the other), a zone Auto couldn't follow because PM doesn't know it yet, or a computer whose
 * zone changed where only a restart catches PM up. It says which part follows which zone, because not
 * knowing was the confusing part. Nothing otherwise.
 *
 * The Manual line describes a choice, so it can be put away (✕), on this computer, until either of
 * its zones changes. The other two ask for something (a restart, a zone PM can't follow yet), so
 * they stay.
 *
 * The wording and the decision are `lib/timeZoneMode.ts`'s; the state is UserTimeContext's (the main
 * window and the pop-out Calendar). `onOpenSettings` adds a way to the time zone control.
 */
export function ZoneNotice({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const notice = useOptionalUserTime()?.notice;
  const [dismissed, setDismissed] = useState(readMismatchDismissed);
  // Put away in another window (the main one or the pop-out): the `storage` event fires in the
  // OTHER windows of this origin, so this one hears about it and reads again.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === MISMATCH_DISMISSED_KEY) setDismissed(readMismatchDismissed());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  if (!notice) return null;
  const key = mismatchKey(notice);
  if (key && key === dismissed) return null;
  return (
    <Callout
      tone="info"
      variant="strip"
      size="md"
      // A restart or a refused zone appears while PM is open, so it is announced; a Manual zone's
      // line is there when the tab opens.
      live={notice.kind !== "mismatch"}
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-ui"
      data-testid="zone-notice"
    >
      <span className="min-w-0">{zoneNoticeText(notice)}</span>
      <span className="flex shrink-0 items-center gap-1">
        {notice.kind !== "restart" && onOpenSettings && (
          <Button variant="tertiary" size="sm" onClick={onOpenSettings}>
            Time zone settings
          </Button>
        )}
        {key && (
          <IconButton
            label="Dismiss"
            variant="subtle"
            onClick={() => {
              writeMismatchDismissed(key);
              setDismissed(key);
            }}
          >
            ✕
          </IconButton>
        )}
      </span>
    </Callout>
  );
}
