// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Focus's Upcoming in the small always-on-top window: the same list or days, with the same choices, read
// from what PM holds already. It asks no provider for changes, which the main window does. What is clicked
// opens there too (`openTarget`): the card of an event is made for the big window, and this one may read
// no contacts.
//
// A chunk of its own, loaded when it is asked for.

import { useEffect, useState } from "react";
import { calendarOverview, listCalendarEvents, onCalendarSynced } from "../../lib/ipc";
import { followStoredPrefs, hydrateStoredPrefs } from "../../lib/storedPrefs";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import { openTarget, TARGET_PREFIX } from "../../lib/targets";
import type { AgendaEvent, Calendar } from "../../lib/types";
import { upcomingRows, useUpcomingOverlays } from "../../lib/upcoming";
import type { ModView } from "../../lib/nav";
import { FocusUpcoming } from "../FocusUpcoming";
import { Button } from "../ui";
import { say } from "../../kit/lib/words";

const open = (kind: string, what: string | number) =>
  openTarget(`${TARGET_PREFIX}${kind}/${encodeURIComponent(what)}`);

interface Read {
  events: AgendaEvent[];
  calendars: Calendar[];
  connected: boolean;
}

export function UpcomingPart({ onOpenMod }: { onOpenMod: (view: ModView) => void }) {
  const [read, setRead] = useState<Read | null>(null);
  const overlays = useUpcomingOverlays(true);

  useEffect(() => {
    let alive = true;
    let latest = 0;
    const load = async () => {
      const mine = ++latest;
      try {
        // Which calendars are hidden is kept in the store, and read once a session.
        const [events, overview] = await Promise.all([
          listCalendarEvents(),
          calendarOverview(),
          hydrateStoredPrefs(),
        ]);
        if (!alive || mine !== latest) return;
        const { calendars, accounts } = overview;
        setRead({ events, calendars, connected: calendars.length + accounts.length > 0 });
      } catch {
        // Keep what is shown: a locked store has nothing newer to say.
      }
    };
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    const stopSync = subscribeUntilCleanup(() => onCalendarSynced(() => void load()));
    const stopPrefs = followStoredPrefs();
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
      stopSync();
      stopPrefs();
    };
  }, []);

  if (!read) return null;
  const connect = read.connected ? undefined : () => open("place", "settings/connectors");
  if (upcomingRows(read.events, overlays.events, overlays.today).length === 0)
    return (
      <section className="pm-sec">
        <h2 className="pm-h2">{say("Upcoming")}</h2>
        <p className="mt-1 text-sm text-ink3">
          {connect
            ? say("Connect a calendar to see what is coming up.")
            : say("Nothing is coming up.")}
        </p>
        {connect && (
          <Button variant="secondary" size="sm" className="mt-2" onClick={connect}>
            {say("Connect a calendar")}
          </Button>
        )}
      </section>
    );
  return (
    <FocusUpcoming
      listEvents={read.events}
      calendars={read.calendars}
      overlays={overlays}
      onOpenProject={(name) => open("project", name)}
      onOpenMod={onOpenMod}
      onConnectCalendar={connect}
      onOpenElsewhere={(what) =>
        "event" in what ? open("event", what.event) : open("task", what.task)
      }
    />
  );
}
