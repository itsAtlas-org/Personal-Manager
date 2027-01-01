// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One day: how it was, and what was done. Press a mood and the day is kept; what else there is to say comes under
// it. A day can have several entries. Those from another app are shown and not changed here, because its next file
// would bring them back.

import { useId, useState } from "react";

import { dayKey } from "../../lib/calendar-layout";
import { dayInWords, formatHM } from "../../lib/format";
import { sourceName } from "../../lib/health";
import { useMoodEntry } from "../../lib/moodEntry";
import type { MoodDiary, MoodEntry, MoodGroup } from "../../lib/types";
import { say, sayCommas } from "../../kit/lib/words";
import { TimeField } from "../TimeField";
import { Button, Callout, ConfirmDialog, Textarea, cn } from "../ui";
import { MoodFace } from "./MoodFace";
import { MoodFaces } from "./MoodFaces";

const clockNow = (): string => {
  const now = new Date();
  return [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
};

interface Props {
  day: Date;
  today: Date;
  /** Of this day, the first one first. */
  entries: readonly MoodEntry[];
  choices: MoodDiary["choices"];
}

/** Keyed by the day where it is used: another day starts anew. */
export function MoodDayPanel({ day, today, entries, choices }: Props) {
  const own = entries.filter((e) => e.picked !== null);
  const isToday = dayKey(day) === dayKey(today);
  const [open, setOpen] = useState<MoodEntry | null>(own[own.length - 1] ?? null);
  // The id of the one being written, and a number that changes only when another is opened: a new entry gets
  // its id while somebody is typing in it.
  const [writing, setWriting] = useState(open?.id ?? null);
  const [turn, setTurn] = useState(0);
  const show = (entry: MoodEntry | null) => {
    setOpen(entry);
    setWriting(entry?.id ?? null);
    setTurn((n) => n + 1);
  };
  const others = entries.filter((e) => e.id !== writing);
  return (
    <section aria-label={dayInWords(day)} className="flex flex-col gap-5">
      <h2 className="pm-h2">{dayInWords(day)}</h2>
      {others.length > 0 && (
        <ul className="flex flex-col gap-2">
          {others.map((entry) => (
            <li key={entry.id}>
              <Other entry={entry} onOpen={entry.picked === null ? undefined : () => show(entry)} />
            </li>
          ))}
        </ul>
      )}
      <Entry
        key={turn}
        day={day}
        isToday={isToday}
        entry={open}
        choices={choices}
        onKept={setWriting}
        onGone={() => show(null)}
      />
      {writing !== null && (
        <Button variant="tertiary" size="sm" className="self-start" onClick={() => show(null)}>
          {say("+ Another mood for this day")}
        </Button>
      )}
    </section>
  );
}

/** An entry of the day that isn't open. */
function Other({ entry, onOpen }: { entry: MoodEntry; onOpen?: () => void }) {
  const { step, name, time, activities, title, note, from } = entry;
  const body = (
    <>
      <MoodFace mood={step} className="size-7" />
      <span className="min-w-0 flex-1 space-y-0.5 text-left">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 break-words text-sm font-medium text-ink">{name}</span>
          {time !== null && (
            <span className="font-num text-xs text-ink3">{formatHM(time.slice(0, 5))}</span>
          )}
          {onOpen === undefined && (
            <span className="ml-auto text-xs text-ink3">
              {say("From {app}", { app: sourceName(from) })}
            </span>
          )}
        </span>
        {activities.length > 0 && (
          <span className="block break-words text-xs text-ink3">{sayCommas(activities)}</span>
        )}
        {title !== null && <span className="block break-words text-sm text-ink">{title}</span>}
        {note !== null && (
          <span className="block whitespace-pre-line break-words text-sm text-ink2">{note}</span>
        )}
      </span>
    </>
  );
  const look = "flex w-full items-start gap-3 rounded-[var(--radius)] border border-border p-3";
  return onOpen === undefined ? (
    <div className={look}>{body}</div>
  ) : (
    <button type="button" onClick={onOpen} className={cn(look, "hover:border-ink4")}>
      {body}
    </button>
  );
}

function Entry({
  day,
  isToday,
  entry,
  choices,
  onKept,
  onGone,
}: {
  day: Date;
  isToday: boolean;
  entry: MoodEntry | null;
  choices: MoodDiary["choices"];
  onKept: (id: string) => void;
  onGone: () => void;
}) {
  const { now, state, error, change, keep, remove } = useMoodEntry(
    {
      id: entry?.id ?? null,
      day: dayKey(day),
      time: entry ? entry.time : isToday ? clockNow() : null,
      step: entry?.step ?? null,
      activities: entry?.picked ?? [],
      note: entry?.note ?? "",
    },
    onKept,
  );
  const [asking, setAsking] = useState(false);
  const ids = useId();
  const has = new Set(now.activities);
  const toggle = (id: string) =>
    change({
      activities: has.has(id) ? now.activities.filter((a) => a !== id) : [...now.activities, id],
    });
  return (
    <div className="flex flex-col gap-5">
      <div role="group" aria-labelledby={`${ids}-how`} data-help="mood-pick">
        <h3 id={`${ids}-how`} className="mb-2 text-sm font-medium text-ink">
          {isToday ? say("How is today?") : say("How was this day?")}
        </h3>
        <MoodFaces words={choices.words} picked={now.step} onPick={(step) => change({ step })} />
      </div>
      {error !== null && (
        <Callout tone="danger" size="sm" role="alert">
          <div className="flex flex-wrap items-center gap-2">
            <span>{say("This isn't kept yet: {why}", { why: error })}</span>
            <Button variant="tertiary" size="sm" onClick={keep}>
              {say("Try again")}
            </Button>
          </div>
        </Callout>
      )}
      {now.step !== null && (
        <>
          {choices.groups.map((group) => (
            <Group key={group.id} group={group} has={has} onToggle={toggle} />
          ))}
          <div>
            <label htmlFor={`${ids}-note`} className="mb-1.5 block text-sm font-medium text-ink">
              {say("Your note")}
            </label>
            <Textarea
              id={`${ids}-note`}
              rows={4}
              value={now.note}
              onChange={(e) => change({ note: e.target.value }, true)}
              onBlur={keep}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {now.time === null ? (
              <Button variant="tertiary" size="sm" onClick={() => change({ time: "20:00" })}>
                {say("Add a time")}
              </Button>
            ) : (
              <span className="flex items-center gap-2">
                <TimeField
                  compact
                  ariaLabel={say("When it was")}
                  value={now.time.slice(0, 5)}
                  held={entry?.time?.slice(0, 5)}
                  onChange={(time) => change({ time })}
                />
                <Button variant="tertiary" size="sm" onClick={() => change({ time: null })}>
                  {say("No time")}
                </Button>
              </span>
            )}
            <Kept state={state} />
            <Button
              variant="tertiary"
              size="sm"
              className="ml-auto"
              onClick={() => setAsking(true)}
            >
              {say("Delete this entry")}
            </Button>
          </div>
        </>
      )}
      <ConfirmDialog
        open={asking}
        title={say("Delete this entry?")}
        confirmLabel={say("Delete")}
        danger
        onClose={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          void remove().then((gone) => gone && onGone());
        }}
      >
        {say("The mood, what you picked and your note are deleted. This can't be undone.")}
      </ConfirmDialog>
    </div>
  );
}

/** Says that it is kept, for who looks for a Save button. */
function Kept({ state }: { state: "saving" | "saved" | null }) {
  return (
    <span role="status" className="text-xs text-ink3">
      {state === "saved" ? say("Saved") : state === "saving" ? say("Saving…") : ""}
    </span>
  );
}

/** What can be picked of one group. One that isn't offered any more stays where this day has it. */
function Group({
  group,
  has,
  onToggle,
}: {
  group: MoodGroup;
  has: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  // What the day had when it was opened stays in its place when it is unpicked.
  const [had] = useState(has);
  const title = useId();
  const offered = group.activities.filter(
    (a) => (!a.hidden && !group.hidden) || has.has(a.id) || had.has(a.id),
  );
  if (offered.length === 0) return null;
  return (
    // No fieldset: WebKit gives one twice the room of its legend until something makes it lay out again.
    <div role="group" aria-labelledby={title}>
      <h3 id={title} className="mb-2 text-sm font-medium text-ink">
        {group.name}
      </h3>
      <div className="flex flex-wrap gap-1.5">
        {offered.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            data-activity={id}
            aria-pressed={has.has(id)}
            onClick={() => onToggle(id)}
            className={cn(
              "max-w-full break-words rounded-full border px-3 py-1 text-sm transition-colors",
              has.has(id)
                ? "border-ink bg-ink text-bg"
                : "border-border2 text-ink2 hover:border-ink4 hover:text-ink",
            )}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
