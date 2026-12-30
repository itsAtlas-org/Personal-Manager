// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own window for keeping a mod's list in the person's Google Calendar (`ui.openCalendarSync`, #1405).
// Off until they turn it on here: they pick the calendar, see every event as PM will write it, and press the
// button. PM then writes what was shown and nothing else (`digest`), and keeps the two together from then on.
//
// The mod's frame never sees any of this and isn't told which calendar it is. It chose when this window
// appeared, so the button waits a moment (`useHold`).

import { useId, useState } from "react";

import { formatDateOnly, formatDateTime } from "../../lib/format";
import type { ModCalendarSyncItem, ModCalendarSyncView } from "../../lib/modsTypes";
import { useHold } from "../mapData/useHold";
import { Button, Callout, Dialog, Select } from "../ui";
import type { ModSource } from "./modPageHooks";
import { modText } from "./modText";
import { repeatWords } from "./PickEventsWindow";
import { useModCalendarSync } from "./useModCalendarSync";

const events = (n: number) => (n === 1 ? "1 event" : `${n} events`);

/** The accounts that have a Google calendar, each with its calendars. */
function byAccount(
  calendars: ModCalendarSyncView["calendars"],
): [string, ModCalendarSyncView["calendars"]][] {
  const accounts = [...new Set(calendars.map((c) => c.account))];
  return accounts.map((a) => [a, calendars.filter((c) => c.account === a)]);
}

export function SyncCalendarWindow({ from, onClose }: { from: ModSource; onClose: () => void }) {
  const name = modText(from.name);
  const sync = useModCalendarSync(from.modId);
  const { view, busy, wrong } = sync;
  /** The items the person took their own event off of: PM makes one of its own for those. */
  const [apart, setApart] = useState<ReadonlySet<string>>(new Set());
  const [changed, setChanged] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const on = view !== null && view.on !== null;
  const chosen = view?.calendars.find((c) => c.id === sync.calendar);
  const ready = view !== null && !on && chosen?.blocked === null && view.items.length > 0;
  const held = useHold(ready);

  const own = (view?.items ?? []).filter((i) => i.own !== null && !apart.has(i.key));

  async function turnOn() {
    setChanged(false);
    if (!(await sync.turnOn(own.map((i) => i.key)))) setChanged(true);
  }

  async function turnOff(remove: boolean) {
    if (await sync.turnOff(remove)) setLeaving(false);
  }

  const footer = () => {
    if (view === null) return undefined;
    if (!on) {
      return (
        <Button variant="primary" disabled={!ready || held || busy} onClick={() => void turnOn()}>
          {busy ? "Writing…" : `Write ${events(view.items.length)}`}
        </Button>
      );
    }
    if (leaving || view.leaving) {
      return (
        <>
          {!view.leaving && (
            <Button disabled={busy} onClick={() => void turnOff(false)}>
              Leave them there
            </Button>
          )}
          <Button variant="primary" disabled={busy} onClick={() => void turnOff(true)}>
            {busy ? "Removing…" : "Remove PM's events"}
          </Button>
        </>
      );
    }
    return (
      <>
        <Button disabled={busy} onClick={() => setLeaving(true)}>
          Turn off
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => void sync.run(false)}>
          {busy ? "Syncing…" : "Sync now"}
        </Button>
      </>
    );
  };

  return (
    <Dialog
      open
      chrome="bar"
      widthClassName="max-w-lg"
      title={`${name} in Google Calendar`}
      closeLabel={on ? "Close" : "Cancel"}
      onClose={onClose}
      footer={footer()}
    >
      {view === null && !wrong && (
        <p role="status" className="text-sm text-ink3">
          Looking at your calendars…
        </p>
      )}
      {(wrong ?? view?.problem) && (
        <Callout tone="danger" className="mb-3">
          {wrong ?? view?.problem}
        </Callout>
      )}
      {changed && !wrong && !on && (
        <Callout tone="warning" className="mb-3">
          The list changed while this was open, so nothing was written. Look at it again below.
        </Callout>
      )}
      {view !== null && !on && (
        <Off
          name={name}
          view={view}
          sync={sync}
          own={new Set(own.map((i) => i.key))}
          onOwn={(key, use) =>
            setApart((was) => {
              const now = new Set(was);
              if (use) now.delete(key);
              else now.add(key);
              return now;
            })
          }
        />
      )}
      {view !== null && on && (
        <On
          name={name}
          view={view}
          leaving={leaving || view.leaving}
          busy={busy}
          onYes={() => void sync.run(true)}
        />
      )}
    </Dialog>
  );
}

function Off({
  name,
  view,
  sync,
  own,
  onOwn,
}: {
  name: string;
  view: ModCalendarSyncView;
  sync: ReturnType<typeof useModCalendarSync>;
  own: ReadonlySet<string>;
  onOwn: (key: string, use: boolean) => void;
}) {
  const calendarId = useId();
  const blocked = view.calendars.find((c) => c.id === sync.calendar)?.blocked;
  return (
    <>
      <p className="text-sm text-ink2">
        PM can keep this list in a Google calendar of yours, so it is on your phone too. PM writes
        the events; {name} can't, and isn't told which calendar you choose. What you see below then
        goes to Google.
      </p>
      {view.calendars.length === 0 ? (
        <p className="mt-4 text-sm text-ink3">
          PM has no Google calendar yet. Connect one in Settings, under Connectors.
        </p>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <label htmlFor={calendarId} className="text-sm font-medium text-ink">
            Calendar
          </label>
          <Select
            id={calendarId}
            value={sync.calendar}
            disabled={sync.busy}
            className="min-w-0 max-w-full"
            onChange={(e) => sync.choose(e.target.value)}
          >
            <option value="" disabled>
              Choose a calendar
            </option>
            {byAccount(view.calendars).map(([account, of]) => (
              <optgroup key={account} label={account}>
                {of.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </div>
      )}
      {blocked && (
        <Callout tone="warning" className="mt-3">
          {blocked}
        </Callout>
      )}
      {view.items.length === 0 ? (
        <p role="status" className="mt-4 text-sm text-ink3">
          There is nothing on the list yet.
        </p>
      ) : (
        <>
          <h3 className="mt-5 text-sm font-medium text-ink">What PM will write</h3>
          <p className="mt-1 text-xs text-ink3">
            One repeating all-day event each, shown as free, with these words in its description.
            Nobody is invited.
          </p>
          <ul aria-label="What PM will write" className="mt-2 divide-y divide-border">
            {view.items.map((i) => (
              <WillWrite
                key={i.key}
                item={i}
                own={own.has(i.key)}
                onOwn={(use) => onOwn(i.key, use)}
              />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function WillWrite({
  item,
  own,
  onOwn,
}: {
  item: ModCalendarSyncItem;
  own: boolean;
  onOwn: (use: boolean) => void;
}) {
  return (
    <li className="py-3">
      <p className="break-words text-sm font-medium text-ink">{item.title}</p>
      <p className="text-xs text-ink3">
        {repeatWords(item.repeat)}, from {formatDateOnly(item.start)}
      </p>
      <p className="mt-1.5 whitespace-pre-wrap break-words border-l-2 border-border pl-3 text-xs text-ink2">
        {item.text}
      </p>
      {item.own !== null && (
        <label className="mt-2 flex cursor-pointer items-start gap-2 text-xs text-ink2">
          <input
            type="checkbox"
            checked={own}
            onChange={(e) => onOwn(e.target.checked)}
            className="mt-0.5 accent-[var(--accent)]"
          />
          <span className="min-w-0 break-words">
            Put it in your own event “{item.own || "(No title)"}”, which is in this calendar
            already. PM adds its words to the description and leaves the rest as it is.
          </span>
        </label>
      )}
    </li>
  );
}

function On({
  name,
  view,
  leaving,
  busy,
  onYes,
}: {
  name: string;
  view: ModCalendarSyncView;
  leaving: boolean;
  busy: boolean;
  onYes: () => void;
}) {
  const calendar = view.calendars.find((c) => c.id === view.on);
  if (leaving) {
    return (
      <p className="text-sm text-ink2">
        {view.leaving
          ? `${events(view.events)} still to go. PM tries again by itself, or press the button.`
          : `PM can take out the ${events(view.events)} it keeps there, or leave them as they are and stop. From an event of your own it only takes its words.`}
      </p>
    );
  }
  return (
    <div className="space-y-3 text-sm text-ink2">
      <p>
        On. PM keeps {events(view.events)} in{" "}
        <span className="font-medium text-ink">
          {calendar ? `${calendar.name} (${calendar.account})` : "a calendar PM doesn't show now"}
        </span>
        . A change in {name} goes there by itself.
      </p>
      {view.last && <p className="text-xs text-ink3">Last synced {formatDateTime(view.last)}.</p>}
      {view.changed > 0 && (
        <Callout tone="info">
          {events(view.changed)} changed in Google Calendar. {name} asks you what to do with it, and
          PM leaves it alone until then.
        </Callout>
      )}
      {view.asks > 0 && (
        <Callout tone="warning">
          <p>
            {name} no longer has {view.asks} of these, so PM would delete {events(view.asks)}. That
            is a lot at once, so it waits for you.
          </p>
          <Button size="sm" className="mt-2" disabled={busy} onClick={onYes}>
            Delete {events(view.asks)}
          </Button>
        </Callout>
      )}
    </div>
  );
}
