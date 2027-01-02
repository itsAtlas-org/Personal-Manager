// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who is on an event in PM alone, beside its guests: nobody here is invited, emailed or written to the
// calendar. And PM's own reminder of the event, which names them (Focus shows it, `EventReminders`).
//
// `PeopleOnEvent` is an event PM holds: its details and its editor show it, whatever the calendar lets
// PM change, and what is chosen is kept at once. Mount it keyed by the event's row id. `NewEventPeople` is
// an event that isn't there yet: the editor holds what is chosen (`NewEventKept`) until it is made.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  remindChoices,
  remindLabel,
  withPerson,
  type KeptPerson,
  type NewEventKept,
} from "../../../lib/eventPeople";
import {
  eventKept,
  onEventKeptChanged,
  onPeopleChanged,
  putPersonOnEvent,
  remindOfEvent,
} from "../../../lib/ipc";
import { subscribeUntilCleanup } from "../../../lib/subscribe";
import type { EventKept, EventPerson, EventProjectReach, PersonRow } from "../../../lib/types";
import { PersonPicker } from "../../people/PersonPicker";
import { Button, Select } from "../../ui";
import { Field } from "./PopoverField";
import { say } from "../../../kit/lib/words";

const ONLY_PM = say("Only in PM. Nobody is invited.");

// --- the parts both share ---

/** One name, as a link to its record where the page can open one, and a way to take it off. */
export function PersonChip({
  name,
  note,
  onOpen,
  onRemove,
  removeLabel = say("Take {name} off this event", { name }),
  disabled = false,
}: {
  name: string;
  /** Said after the name: "only this one". */
  note?: string;
  onOpen?: () => void;
  onRemove: () => void;
  /** What the way off is called, where it isn't an event the person is on. */
  removeLabel?: string;
  disabled?: boolean;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-[var(--radius-sm)] bg-surface px-1.5 py-0.5 text-xs">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          title={say("Open {name}", { name })}
          className="truncate text-accent-text hover:brightness-110 focus-visible:outline-2 focus-visible:outline-accent-text"
        >
          {name}
        </button>
      ) : (
        <span className="truncate text-ink">{name}</span>
      )}
      {note && <span className="shrink-0 text-ink3">{note}</span>}
      <button
        type="button"
        aria-label={removeLabel}
        disabled={disabled}
        onClick={onRemove}
        className="shrink-0 px-0.5 text-ink3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent-text"
      >
        ×
      </button>
    </span>
  );
}

function RemindSelect({
  days,
  onChange,
  disabled,
}: {
  days: number | null;
  onChange: (days: number | null) => void;
  disabled?: boolean;
}) {
  return (
    <Select
      aria-label={say("Remind me in PM")}
      compact
      disabled={disabled}
      value={days ?? ""}
      onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
      className="min-w-0"
    >
      <option value="">{remindLabel(null)}</option>
      {remindChoices(days).map((d) => (
        <option key={d} value={d}>
          {remindLabel(d)}
        </option>
      ))}
    </Select>
  );
}

/** "Only this one", for a choice on a repeating event. */
function OnlyThis({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (only: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-ink2">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      {say("Only this one")}
    </label>
  );
}

/** Escape closes the choice in hand, never what it is in. */
const escapeTo = (close: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  e.preventDefault();
  close();
};

// --- an event that isn't there yet ---

/** The chips of who a new event will have. */
export function KeptChips({
  people,
  onChange,
  disabled,
}: {
  people: readonly KeptPerson[];
  onChange: (people: readonly KeptPerson[]) => void;
  disabled?: boolean;
}) {
  if (people.length === 0) return null;
  return (
    <div role="group" aria-label={say("People on this event")} className="flex flex-wrap gap-1.5">
      {people.map((p) => (
        <PersonChip
          key={p.id}
          name={p.name}
          disabled={disabled}
          onRemove={() => onChange(people.filter((x) => x.id !== p.id))}
        />
      ))}
    </div>
  );
}

export function NewEventPeople({
  value,
  onChange,
  disabled,
}: {
  value: NewEventKept;
  onChange: (kept: NewEventKept) => void;
  disabled: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const on = useMemo(() => new Set(value.people.map((p) => p.id)), [value.people]);
  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex min-w-0 flex-col items-start gap-2">
        <legend className="mb-1 text-sm text-ink2">{say("People")}</legend>
        <KeptChips
          people={value.people}
          disabled={disabled}
          onChange={(people) => onChange({ ...value, people })}
        />
        {adding && !disabled ? (
          <div className="w-full" onKeyDown={escapeTo(() => setAdding(false))}>
            <PersonPicker
              exclude={on}
              leaveOutYou
              label={say("Add a person to this event")}
              onPick={(p) => {
                onChange({ ...value, people: withPerson(value.people, p) });
                setAdding(false);
              }}
            />
          </div>
        ) : (
          <Button variant="tertiary" size="sm" disabled={disabled} onClick={() => setAdding(true)}>
            {say("Add a person")}
          </Button>
        )}
        <p className="text-xs text-ink3">{ONLY_PM}</p>
      </fieldset>
      <div className="flex flex-col items-start gap-1">
        <span className="text-sm text-ink2">{say("Remind me in PM")}</span>
        <RemindSelect
          days={value.days}
          disabled={disabled}
          onChange={(days) => onChange({ ...value, days })}
        />
      </div>
    </div>
  );
}

// --- an event PM holds ---

interface Props {
  /** The event's row id. */
  eventId: string;
  /** The event is over, so there is nothing left to remind of. */
  past?: boolean;
  /** Opens a person's record; without it a name is only a name. */
  onOpenPerson?: (uid: string) => void;
  /** Who is on it as it reads now, for the names in the title. */
  onPeople?: (people: EventPerson[]) => void;
  /** Picked at an "@" in the editor's title: on the event once it is saved. */
  waiting?: readonly KeptPerson[];
  onDropWaiting?: (id: number) => void;
  /** Laid out as the editor's fields are, rather than as the details' lines. */
  editor?: boolean;
}

export function PeopleOnEvent({
  eventId,
  past = false,
  onOpenPerson,
  onPeople,
  waiting = [],
  onDropWaiting,
  editor = false,
}: Props) {
  const [kept, setKept] = useState<EventKept | null>(null);
  const [adding, setAdding] = useState(false);
  const [onlyThis, setOnlyThis] = useState(false);
  // Someone on every occurrence, being taken off: this one, or all of them?
  const [leaving, setLeaving] = useState<EventPerson | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failed, setFailed] = useState("");
  const latest = useRef(0);
  const alive = useRef(true);
  const addRef = useRef<HTMLButtonElement>(null);
  const focusAdd = useRef(false);

  useEffect(() => {
    alive.current = true;
    const read = () => {
      const asked = ++latest.current;
      eventKept(eventId)
        .then((got) => {
          if (alive.current && asked === latest.current) setKept(got);
        })
        // The row has gone, or this isn't a calendar's event: nothing to say here.
        .catch(() => {});
    };
    read();
    const offKept = subscribeUntilCleanup(() => onEventKeptChanged(read));
    const offPeople = subscribeUntilCleanup(() => onPeopleChanged(read));
    return () => {
      alive.current = false;
      offKept();
      offPeople();
    };
  }, [eventId]);

  useEffect(() => {
    if (kept) onPeople?.(kept.people);
  }, [kept, onPeople]);

  // What closed is gone with its focus: back to the button that opened it.
  useEffect(() => {
    if (!focusAdd.current || !addRef.current) return;
    focusAdd.current = false;
    addRef.current.focus();
  });

  const close = useCallback(() => {
    focusAdd.current = true;
    setAdding(false);
    setLeaving(null);
  }, []);

  const on = useMemo(
    () => new Set([...(kept?.people ?? []).map((p) => p.id), ...waiting.map((p) => p.id)]),
    [kept, waiting],
  );

  async function keep(change: () => Promise<EventKept>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailed("");
    try {
      const now = await change();
      if (!alive.current) return;
      latest.current += 1;
      setKept(now);
    } catch (e) {
      if (alive.current) setFailed(String(e));
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  if (!kept) return null;

  const reach = (only: boolean): EventProjectReach =>
    kept.repeats && only ? "only_this" : "every";
  const put = (person: number, coming: boolean, only: boolean) =>
    void keep(() => putPersonOnEvent(eventId, person, coming, reach(only)));
  function add(person: PersonRow) {
    put(person.id, true, onlyThis);
    close();
  }
  function takeOff(person: EventPerson) {
    if (kept?.repeats && !person.only_this) setLeaving(person);
    else put(person.id, false, person.only_this);
  }

  const people: ReactNode = !kept.linkable ? (
    <p className="text-ink3">
      {say("People can't be kept here, because this calendar gives the event no permanent ID.")}
    </p>
  ) : (
    <div className="flex flex-col items-start gap-1.5">
      {(kept.people.length > 0 || waiting.length > 0) && (
        <div className="flex max-w-full flex-wrap gap-1.5">
          {kept.people.map((p) => (
            <PersonChip
              key={p.id}
              name={p.name}
              note={kept.repeats && p.only_this ? say("only this one") : undefined}
              onOpen={onOpenPerson && (() => onOpenPerson(p.uid))}
              onRemove={() => takeOff(p)}
              disabled={busy}
            />
          ))}
          {waiting.map((p) => (
            <PersonChip
              key={p.id}
              name={p.name}
              note={say("when you save")}
              onRemove={() => onDropWaiting?.(p.id)}
            />
          ))}
        </div>
      )}
      {leaving ? (
        <div
          role="group"
          aria-label={say("Take {name} off", { name: leaving.name })}
          onKeyDown={escapeTo(close)}
          className="flex flex-col gap-1"
        >
          <p>{say("Take {name} off which?", { name: leaving.name })}</p>
          <div className="flex flex-wrap gap-1">
            {[true, false].map((only) => (
              <Button
                key={String(only)}
                variant="secondary"
                size="sm"
                autoFocus={only}
                onClick={() => {
                  put(leaving.id, false, only);
                  close();
                }}
              >
                {only ? say("Only this one") : say("Every time")}
              </Button>
            ))}
            <Button variant="tertiary" size="sm" onClick={close}>
              {say("Cancel")}
            </Button>
          </div>
        </div>
      ) : adding ? (
        <div className="flex w-full flex-col gap-1.5" onKeyDown={escapeTo(close)}>
          <PersonPicker
            exclude={on}
            leaveOutYou
            label={say("Add a person to this event")}
            onPick={add}
          />
          {kept.repeats && <OnlyThis checked={onlyThis} onChange={setOnlyThis} />}
          <p className="text-xs text-ink3">{ONLY_PM}</p>
        </div>
      ) : (
        <Button
          ref={addRef}
          variant="tertiary"
          size="sm"
          aria-disabled={busy || undefined}
          onClick={() => setAdding(true)}
        >
          {say("Add a person")}
        </Button>
      )}
      {/* Always there (empty, it takes no room), so a screen reader hears it. */}
      <p role="status" className="text-st-due [overflow-wrap:anywhere]">
        {failed}
      </p>
    </div>
  );

  const remind = kept.linkable && (!past || kept.repeats || kept.remind) && (
    <div className="flex flex-wrap items-center gap-2">
      <RemindSelect
        days={kept.remind?.days ?? null}
        disabled={busy}
        onChange={(days) =>
          void keep(() => remindOfEvent(eventId, days, reach(kept.remind?.only_this ?? false)))
        }
      />
      {kept.repeats && kept.remind && (
        <OnlyThis
          checked={kept.remind.only_this}
          disabled={busy}
          onChange={(only) =>
            void keep(() => remindOfEvent(eventId, kept.remind?.days ?? null, reach(only)))
          }
        />
      )}
    </div>
  );

  if (!editor) {
    return (
      <>
        <Field label={say("People")}>{people}</Field>
        {remind && <Field label={say("Reminder")}>{remind}</Field>}
      </>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div
        role="group"
        aria-label={say("People")}
        className="flex min-w-0 flex-col gap-1 text-xs text-ink2"
      >
        <span className="text-sm">{say("People")}</span>
        {people}
      </div>
      {remind && (
        <div className="flex flex-col items-start gap-1">
          <span className="text-sm text-ink2">{say("Remind me in PM")}</span>
          {remind}
        </div>
      )}
    </div>
  );
}
