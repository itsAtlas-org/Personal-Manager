// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The event fields both editors share (#884): changing an event (`EventEditor`) and creating one
// (`NewEventEditor`) show the same title, When, zone and choice controls, so they live here once.
// The Repeat row is here too (C11): both editors and quick create draw it.
//
// Time fields never use `<input type="time">` (WebKitGTK has no widget): TimeField and DateField.

import type { ReactNode } from "react";
import type { EventVisibility, PersonRow, ShowAs, TimeDraft } from "../../../lib/types";
import {
  dateFieldId,
  type BadDates,
  type EditorFields,
  type EndChoice,
} from "../../../lib/calendarEdit/eventDraft";
import { badDateText } from "../../../lib/calendarEdit/editReasons";
import {
  movedStartText,
  startDateOf,
  type RepeatValue,
} from "../../../lib/calendarEdit/recurrenceDraft";
import { cityOf } from "../../../lib/zoneLabel";
import { Button, Input, SegmentedControl, Select, Textarea, Toggle, useFieldA11y } from "../../ui";
import { DateField } from "../../DateField";
import { TimeField } from "../../TimeField";
import { ZoneSearchList } from "../ZoneSearchList";
import { MentionInput } from "./MentionInput";
import { RecurrenceSelect, type Standing } from "./RecurrenceSelect";
import type { RepeatState } from "./useRepeat";
import { say, sayAs } from "../../../kit/lib/words";

export type Timed = Extract<TimeDraft, { kind: "timed" }>;

type Half = "start" | "end";

/** Each half's date field under When, by the event's kind: its name, on screen and in a refusal. */
const DATE_FIELD = {
  timed: { start: say("Start date"), end: say("End date") },
  all_day: { start: say("First day"), end: say("Last day") },
} as const;

/** The one date field of an event that is one whole day (a birthday, C20). */
const ONE_DAY = { start: say("Date"), end: say("Date") } as const;

const SHOW_AS: { value: ShowAs; label: string }[] = [
  { value: "busy", label: say("Busy") },
  { value: "free", label: sayAs("not busy", "Free") },
];

const VISIBILITY: { value: EventVisibility; label: string }[] = [
  { value: "default", label: say("Calendar default") },
  { value: "public", label: say("Public") },
  { value: "private", label: say("Private") },
];

export const NO_ZONE = say(
  "PM couldn't tell which time zone this computer is in, so it can't change times. Set the time zone in your system settings.",
);
/** A new event's line (the full editor's and quick create's): there nothing can be saved, which it
 *  has to say. */
export const NO_ZONE_CREATE = say(
  "PM couldn't tell which time zone this computer is in, so it can't save a new event. Set the time zone in your system settings.",
);

/** `date` (`YYYY-MM-DD`) moved by `days`. */
function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (`YYYY-MM-DD`). */
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Busy or free. */
export function ShowAsControl({
  value,
  disabled,
  onChange,
}: {
  value: ShowAs;
  disabled: boolean;
  onChange: (v: ShowAs) => void;
}) {
  return (
    <SegmentedControl
      ariaLabel={say("Shows as")}
      options={SHOW_AS}
      value={value}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

/** Who sees the event's details. `confidential` offers Google's older choice too (only when the
 *  event has it); `privateOff` greys out Private, for a calendar that can't hold a private event. */
export function VisibilitySelect({
  value,
  disabled,
  onChange,
  confidential = false,
  privateOff = false,
  publicOff = false,
}: {
  value: EventVisibility;
  disabled: boolean;
  onChange: (v: EventVisibility) => void;
  confidential?: boolean;
  privateOff?: boolean;
  /** Outlook has no "Public": a new event there can't have it, and none it holds does. */
  publicOff?: boolean;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-ink2">
      {say("Visibility")}
      <Select
        compact
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as EventVisibility)}
      >
        {VISIBILITY.filter((v) => !(publicOff && v.value === "public")).map((v) => (
          <option key={v.value} value={v.value} disabled={v.value === "private" && privateOff}>
            {v.label}
          </option>
        ))}
        {confidential && <option value="confidential">{say("Confidential")}</option>}
      </Select>
    </label>
  );
}

/** A labelled text field (one line, or several). */
export function TextRow({
  label,
  value,
  onChange,
  disabled,
  multiline,
  onPerson,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  multiline?: boolean;
  /** A one-line field that finds a contact at "@": who was picked, their name in the text already. */
  onPerson?: (person: PersonRow) => void;
}) {
  const a11y = useFieldA11y();
  return (
    <div className="flex flex-col gap-1">
      <label {...a11y.labelProps} className="text-sm text-ink2">
        {label}
      </label>
      {multiline ? (
        <Textarea
          {...a11y.controlProps}
          rows={4}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : onPerson ? (
        <MentionInput
          {...a11y.controlProps}
          value={value}
          disabled={disabled}
          onChange={onChange}
          onPick={onPerson}
        />
      ) : (
        <Input
          {...a11y.controlProps}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

/** The time-zone search under When, with a way to keep the zone as it is. */
export function ZonePanel({
  onPick,
  onKeep,
}: {
  onPick: (zone: string) => void;
  onKeep: () => void;
}) {
  return (
    <div
      className="rounded-[var(--radius-sm)] border border-border2 p-2"
      onKeyDown={(e) => {
        // Escape closes this panel, not the whole editor.
        if (e.key === "Escape") {
          e.stopPropagation();
          onKeep();
        }
      }}
    >
      <ZoneSearchList autoFocus onPick={onPick} />
      <Button variant="tertiary" size="xs" onClick={onKeep}>
        {say("Keep the zone")}
      </Button>
    </div>
  );
}

/** When: all day or timed, the dates and times, and the zone(s). */
export function WhenFields({
  id,
  draft,
  badDates,
  held,
  endChoices,
  endMin,
  disabled,
  onChange,
  onRejectDate,
  onAcceptDate,
  moveStart,
  moveEndDate,
  onSwitchKind,
  canSwitchKind,
  onPickZone,
  repeat,
  oneDay = false,
}: {
  /** What its date fields' ids start with (`dateFieldId`), so a save can find one. */
  id: string;
  draft: EditorFields;
  /** Text each half's date field couldn't read, said under the fields. */
  badDates: BadDates;
  /** Google's timed start and end, kept on offer in the time lists. */
  held: Timed | null;
  /** The End time list: times after the start, with the event's length. */
  endChoices: readonly EndChoice[];
  /** The first day the End date can be. */
  endMin: string | undefined;
  disabled: boolean;
  onChange: (t: TimeDraft) => void;
  /** A date field gave up on typed text it couldn't read, and showed its date again: `half` is the
   *  part of the event it sets (Start date or First day, End date or Last day). */
  onRejectDate: (half: Half, text: string) => void;
  /** That half's date field was given a date, typed or picked. */
  onAcceptDate: (half: Half) => void;
  moveStart: (t: Timed, date: string, time: string) => Timed;
  moveEndDate: (t: Timed, date: string) => Timed;
  onSwitchKind: () => void;
  canSwitchKind: boolean;
  onPickZone: (which: "both" | "start" | "end") => void;
  /** The Repeat row (`RepeatRow`), drawn last: Google puts "Does not repeat" under the date and
   *  time, and inside this fieldset it is off whenever the times are. */
  repeat?: ReactNode;
  /** Only one whole day may be chosen (a birthday, C20): no All day switch, one date field named
   *  "Date", and a new date moves the end with it. A timed draft can't arise (Google holds a
   *  birthday all day); were one to, it draws as any other, and the backend refuses it. */
  oneDay?: boolean;
}) {
  const t = draft.time;
  const single = oneDay && t.kind === "all_day";
  const names = single ? ONE_DAY : DATE_FIELD[t.kind];
  const lineId = (half: Half) => `${dateFieldId(id, half)}-refused`;
  // What every date field here shares, for the half of the event it sets: a refusal it holds marks
  // it wrong and points it at the line that names it.
  const dateProps = (half: Half) => ({
    id: dateFieldId(id, half),
    ariaLabel: names[half],
    clearable: false,
    disabled,
    refused: badDates[half] !== null,
    describedBy: badDates[half] !== null ? lineId(half) : undefined,
    onReject: (text: string) => onRejectDate(half, text),
    onAccept: () => onAcceptDate(half),
  });
  return (
    // Never wider than the editor: a fieldset is as wide as its widest content unless told otherwise.
    <fieldset className="flex min-w-0 flex-col gap-2" disabled={disabled}>
      <legend className="text-sm text-ink2">{say("When")}</legend>
      {!single && (
        // As wide as the switch and its words, no wider: a label passes a click anywhere in it to
        // the switch, and stretched across the editor it switched All day from empty space.
        <label className="flex w-fit items-center gap-2 text-xs text-ink3">
          <Toggle
            ariaLabel={say("All day")}
            checked={t.kind === "all_day"}
            disabled={disabled || !canSwitchKind}
            onChange={onSwitchKind}
          />
          {say("All day")}
        </label>
      )}
      {single ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink3">
          <DateField
            {...dateProps("start")}
            value={t.first_day}
            onCommit={(day) => onChange({ kind: "all_day", first_day: day, last_day: day })}
          />
        </div>
      ) : t.kind === "all_day" ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink3">
          <DateField
            {...dateProps("start")}
            value={t.first_day}
            // Moving the first day moves the whole event; the last day alone changes its length.
            onCommit={(first_day) =>
              onChange({
                ...t,
                first_day,
                last_day: addDays(t.last_day, daysBetween(t.first_day, first_day)),
              })
            }
          />
          <span>{sayAs("between two times", "to")}</span>
          <DateField
            {...dateProps("end")}
            value={t.last_day}
            min={t.first_day}
            onCommit={(last_day) => onChange({ ...t, last_day })}
          />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink3">
            <span className="w-10">{say("Starts")}</span>
            <DateField
              {...dateProps("start")}
              value={t.start_date}
              onCommit={(d) => onChange(moveStart(t, d, t.start_time))}
            />
            <TimeField
              ariaLabel={say("Start time")}
              compact
              value={t.start_time}
              held={held?.start_time}
              disabled={disabled}
              onChange={(hm) => onChange(moveStart(t, t.start_date, hm))}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink3">
            <span className="w-10">{say("Ends")}</span>
            <DateField
              {...dateProps("end")}
              value={t.end_date}
              min={endMin}
              onCommit={(end_date) => onChange(moveEndDate(t, end_date))}
            />
            <TimeField
              ariaLabel={say("End time")}
              compact
              value={t.end_time}
              choices={endChoices}
              disabled={disabled}
              onChange={(end_time) => onChange({ ...t, end_time })}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink3">
            {t.start_zone === t.end_zone ? (
              <>
                <span>{say("Times in {startZone}", { startZone: t.start_zone })}</span>
                <Button variant="tertiary" size="xs" onClick={() => onPickZone("both")}>
                  {say("Change time zone")}
                </Button>
                <Button variant="tertiary" size="xs" onClick={() => onPickZone("end")}>
                  {say("End in another zone")}
                </Button>
              </>
            ) : (
              <>
                <span>
                  {say("Starts in {startZone}, ends in {endZone}", {
                    startZone: t.start_zone,
                    endZone: t.end_zone,
                  })}
                </span>
                <Button variant="tertiary" size="xs" onClick={() => onPickZone("start")}>
                  {say("Start zone")}
                </Button>
                <Button variant="tertiary" size="xs" onClick={() => onPickZone("end")}>
                  {say("End zone")}
                </Button>
              </>
            )}
          </div>
        </>
      )}
      {/* A date a field couldn't read, said as it happens and naming the field it points at: each
          half its own line, the same text in both included. */}
      {(["start", "end"] as const).map((half) => {
        const text = badDates[half];
        return (
          text !== null && (
            <p key={half} id={lineId(half)} role="alert" className="text-xs text-st-due">
              {badDateText(names[half], text)}
            </p>
          )
        );
      })}
      {repeat}
    </fieldset>
  );
}

/** The Repeat row (#884, C11): the repeat menu, and under it where the event really starts when its
 *  rule moves it (A27), why the rule can't be saved, and the zone it repeats in when that isn't this
 *  computer's (a weekly 09:00 in New York moves in London's weeks around the clocks changing). What
 *  the backend says of the rule (`view`) is the editor's to ask, since it also stops the editor's
 *  saves. For an existing repeating event the row only names the rule (`judge` off): where each
 *  choice of occurrences starts, or why it can't, is that choice's to say. */
export function RepeatRow({
  value,
  view,
  time,
  zone: repeatsIn,
  deviceZone,
  skippedTime,
  judge = true,
  offReason,
  standing,
  disabled,
  compact,
  onChange,
  onCustom,
}: {
  value: RepeatValue;
  view: RepeatState;
  time: TimeDraft;
  /** The zone it repeats in, for the note, when that isn't its start's: an existing repeating
   *  event's own (null for one that repeats by days). */
  zone?: string | null;
  /** This computer's zone, which the zone note compares the event's with. */
  deviceZone: string | null;
  /** The editor already refuses a start or end the clocks skip. The rule's own refusal then waits
   *  until the time is fixed: for a first occurrence on that day it says the same in other words. */
  skippedTime: boolean;
  /** Say where the rule really starts, and why it can't be saved (a new event, a one-off). */
  judge?: boolean;
  /** Why the row is off, said under it: PM couldn't read how this event repeats. */
  offReason?: string;
  /** An existing repeating event's own rule, which the list always keeps a row for. */
  standing?: Standing | null;
  disabled: boolean;
  compact?: boolean;
  onChange: (value: RepeatValue) => void;
  /** "Custom…" was picked. */
  onCustom: () => void;
}) {
  // A rule repeats in its start's zone; an all-day one in none.
  const zone = repeatsIn !== undefined ? repeatsIn : time.kind === "timed" ? time.start_zone : null;
  const note =
    value.kind !== "once" && zone !== null && deviceZone !== null && zone !== deviceZone
      ? say("Repeats in {zone} time.", { zone: cityOf(zone) })
      : null;
  return (
    <div className="flex flex-col items-start gap-1">
      <RecurrenceSelect
        value={value}
        startDate={startDateOf(time) || null}
        disabled={disabled || offReason !== undefined}
        compact={compact}
        ruleWords={view.state === "ready" ? view.summary : null}
        standing={standing}
        onChange={onChange}
        onCustom={onCustom}
      />
      {/* Always mounted, so a screen reader hears where it starts, or why it can't be saved. */}
      <div aria-live="polite" className="text-xs">
        {judge && view.state === "ready" && view.moved && (
          <p className="text-ink3">{movedStartText(view.starts)}</p>
        )}
        {judge && view.state === "refused" && !skippedTime && (
          <p className="text-st-due">{view.message}</p>
        )}
      </div>
      {offReason && <p className="text-xs text-ink3">{offReason}</p>}
      {note && <p className="text-xs text-ink3">{note}</p>}
    </div>
  );
}
