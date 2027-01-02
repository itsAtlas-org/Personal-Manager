// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one add button on the calendar's top bar, the same shape in the same place in every view, with
// what it makes by default following the view (Bobby: "on week, the + New event dropdown new task, and
// in agenda its + new task, dropdown event"). What each view offers is `addOffer`; this draws it.
//
// New event opens the full editor, as `c` does; Shift+C's quick create opens under the main part
// (`createRef`), which is there in every view. When no calendar can take an event, what makes one
// stays in its place and says why (a tooltip and a click on the main part, a line under a row), rather
// than going grey and silent. New task opens the task editor: a task is PM's own and needs no account.

import { useEffect, useId, useState, type Ref } from "react";
import { addOffer, type AddAction } from "../../lib/calendarBar";
import { addRowKeys, createKeyHint, taskTip } from "../../lib/calendarNavKey";
import { useCharacterShortcuts } from "../../lib/keyboardPrefs";
import { SplitButton, VisuallyHidden, type SplitButtonRow } from "../ui";
import { say } from "../../kit/lib/words";

export interface CalendarAddProps {
  /** A Google account is connected. Without one nothing here makes an event. */
  google: boolean;
  /** Why no new event can be made now, or null when one can. */
  createReason: string | null;
  onCreate: () => void;
  onQuickCreate: () => void;
  onCreateTask: () => void;
  /** Choose a calendar file (.ics) and bring its events in. */
  onBringIn: () => void;
  /** Name a stretch of days as a column of its own. Given on the Runway only. */
  onNewWindow?: () => void;
  /** Open the time-zone menu over the hours. Given only where that menu is on screen. */
  onNewZone?: () => void;
  /** Why no other time zone can be added now, or null when one can. */
  zoneReason?: string | null;
  /** The main part: quick create opens under it, and gives focus back to it. */
  createRef?: Ref<HTMLButtonElement>;
}

/** How long a click's "why not" stays under the button. */
const SAID_MS = 6000;

export function CalendarAddButton({
  agenda,
  google,
  createReason,
  onCreate,
  onQuickCreate,
  onCreateTask,
  onBringIn,
  onNewWindow,
  onNewZone,
  zoneReason = null,
  createRef,
}: CalendarAddProps & { agenda: boolean }) {
  const reasonId = useId();
  // The keys are named only while single-key shortcuts are on (Settings → Accessibility → Keyboard).
  const letters = useCharacterShortcuts();
  const offer = addOffer({ agenda, runway: !!onNewWindow, google, zones: !!onNewZone });
  const makesEvent = offer.main === "event";
  const blocked = makesEvent && createReason !== null;

  // A click while none can be made: the reason, said for a moment (a tooltip shows only on hover or
  // focus, and a click doesn't focus a button in WebKit). Counted (0 = not said), so another click
  // starts the moment over and says it again as new text.
  const [said, setSaid] = useState(0);
  useEffect(() => {
    if (said === 0) return;
    const t = setTimeout(() => setSaid(0), SAID_MS);
    return () => clearTimeout(t);
  }, [said]);
  useEffect(() => {
    if (!blocked) setSaid(0);
  }, [blocked]);

  const rows: Record<AddAction, Omit<SplitButtonRow, "id">> = {
    task: { label: say("New task"), onSelect: onCreateTask, help: "calendar-new-task" },
    event: {
      label: say("New event"),
      onSelect: onCreate,
      reason: createReason,
      help: "calendar-new-event",
      ...addRowKeys("event", letters),
    },
    quick: {
      label: say("Quick event or task"),
      onSelect: onQuickCreate,
      reason: createReason,
      help: "calendar-new-event",
      ...addRowKeys("quick", letters),
    },
    file: {
      label: say("Bring in a calendar file…"),
      onSelect: onBringIn,
      reason: createReason,
      help: "calendar-bring-in",
    },
    window: { label: say("New window"), onSelect: () => onNewWindow?.(), help: "calendar-runway" },
    zone: {
      label: say("New time zone…"),
      onSelect: () => onNewZone?.(),
      reason: zoneReason,
      separated: true,
      help: "calendar-zones",
    },
  };
  const event = createKeyHint(letters);

  return (
    <div className="relative">
      <SplitButton
        label={say("Add")}
        menuLabel={say("More to add")}
        help={makesEvent ? "calendar-new-event" : "calendar-new-task"}
        mainRef={createRef}
        main={
          makesEvent
            ? {
                label: say("+ New event"),
                tip: createReason ?? event.tip,
                shortcuts: event.shortcuts,
                unavailable: blocked,
                describedBy: blocked ? reasonId : undefined,
                onClick: () => {
                  if (blocked) setSaid((n) => n + 1);
                  else onCreate();
                },
              }
            : {
                label: say("+ New task"),
                // With an account it's + New event in the other views, so it keeps that width here.
                widest: google ? say("+ New event") : undefined,
                // `c` makes an event only while a calendar can take one.
                tip: taskTip(google && createReason === null, letters),
                onClick: onCreateTask,
              }
        }
        rows={offer.menu.map((id) => ({ id, ...rows[id] }))}
      />
      {blocked && (
        <>
          <VisuallyHidden id={reasonId}>{createReason}</VisuallyHidden>
          {/* Under the button, over the calendar: the bar never moves to make room for it. */}
          <span
            role="status"
            className="absolute right-0 top-full z-30 mt-1 w-56 text-xs text-ink3"
          >
            {/* A new node each click: a screen reader says text added, not text unchanged. */}
            {said > 0 && (
              <span
                key={said}
                className="block rounded-[var(--radius-sm)] border border-border bg-panel px-2 py-1 shadow-md"
              >
                {createReason}
              </span>
            )}
          </span>
        </>
      )}
    </div>
  );
}
