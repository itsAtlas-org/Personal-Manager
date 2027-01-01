// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing a calendar file (.ics) in (#1493): what is in the file first, then which calendar, then the
// events made there one by one. The backend holds the file and is named it by a token; this shows what it
// read and what became of it. Nothing is added before "Add", and what the file has that won't come along
// (guests, an event PM can't write) is said before it, not after.
//
// It can be stopped, and gone on with: an event made once is never made again. While it runs the window
// stays, so how it ended is always seen; if it is torn down all the same (the tab is switched), the run
// goes on and the calendar shows what it made.

import { useEffect, useRef, useState } from "react";
import type { CalendarFile, CalendarFileEvent, FileBroughtIn } from "../../../lib/types";
import { targetById, type CreateTargets } from "../../../lib/calendarEdit/createTargets";
import { parseLocal } from "../../../lib/calendar-layout";
import { formatClock, formatNumber, formatDateLocal } from "../../../lib/format";
import { said } from "../../../lib/said";
import { Button, Callout, Dialog, Progress } from "../../ui";
import { say, sayCount } from "../../../kit/lib/words";
import { CalendarPicker } from "./CalendarPicker";
import {
  bringIn,
  chooseFile,
  countThere,
  letFileGo,
  stopBringingIn,
  type PickedFile,
} from "./useEventWrites";

interface Props {
  /** The file picked, or why PM couldn't read it. */
  first: PickedFile;
  targets: CreateTargets;
  /** The calendar to start with; null when none can take an event. */
  calendarId: string | null;
  hidden: ReadonlySet<string>;
  colorOf: (calendarId: string) => string;
  shapeOf: (calendarId: string) => number | undefined;
  /** Something was added: the calendar is read again. */
  onBroughtIn: () => void;
  onClose: () => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** When an event of the file starts, with how it repeats. */
function whenOf(event: CalendarFileEvent): string {
  const start = parseLocal(event.start, event.all_day);
  const day = start
    ? event.all_day
      ? formatDateLocal(start)
      : `${formatDateLocal(start)} ${formatClock(start)}`
    : event.start;
  return event.repeats ? `${day} · ${said(event.repeats)}` : day;
}

/** Why an event of the file can't be brought in. */
function whyText(why: CalendarFile["left_out"][number]["why"]): string {
  switch (why) {
    case "time":
      return say("PM can't read when it starts.");
    case "repeat":
      return say("It repeats in a way PM can't write.");
    case "cancelled":
      return say("The file says it was called off.");
    case "from_then_on":
      return say("It changes a repeating event from one date on, which PM can't bring in.");
  }
}

/** Titles with a reason each, and how many more there are. */
function Reasons({ items, total }: { items: { title: string; why: string }[]; total: number }) {
  const more = total - items.length;
  return (
    <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto text-xs text-ink3">
      {items.map((item, i) => (
        <li key={i}>
          <span className="text-ink2">{item.title.trim() || say("(no title)")}</span>: {item.why}
        </li>
      ))}
      {more > 0 && <li>{sayCount(more, "and {n} more", "and {n} more")}</li>}
    </ul>
  );
}

export function CalendarFileDialog({
  first,
  targets,
  calendarId: startsAt,
  hidden,
  colorOf,
  shapeOf,
  onBroughtIn,
  onClose,
}: Props) {
  const [picked, setPicked] = useState<PickedFile>(first);
  const [calendarId, setCalendarId] = useState(startsAt);
  const [there, setThere] = useState<number | null>(null);
  const [done, setDone] = useState(0);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [result, setResult] = useState<FileBroughtIn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const file = "file" in picked ? picked.file : null;
  const token = file?.token ?? null;
  const target = calendarId ? targetById(targets, calendarId) : undefined;

  // How many are there already, for the calendar picked. It only tells: bringing the file in looks for
  // itself, at the service, so an answer that doesn't come changes nothing.
  useEffect(() => {
    setThere(null);
    if (!token || !calendarId) return;
    let current = true;
    countThere(token, calendarId).then(
      (n) => current && setThere(n),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [token, calendarId]);

  const close = () => {
    if (running) return;
    if (token) void letFileGo(token).catch(() => {});
    onClose();
  };

  const another = async () => {
    const next = await chooseFile();
    if (!next || !alive.current) return;
    setPicked(next);
    setResult(null);
    setError(null);
    setDone(0);
  };

  const start = async () => {
    if (!token || !calendarId || running) return;
    setRunning(true);
    setStopping(false);
    setError(null);
    const before = result?.added ?? 0;
    try {
      const came = await bringIn(token, calendarId, (n) => alive.current && setDone(n));
      if (came.added > before) onBroughtIn();
      if (alive.current) setResult(came);
    } catch (e) {
      if (alive.current) setError(message(e));
    } finally {
      if (alive.current) setRunning(false);
    }
  };

  const stop = () => {
    if (!token) return;
    setStopping(true);
    void stopBringingIn(token).catch(() => {});
  };

  const left = Math.max(0, (file?.total ?? 0) - (there ?? 0));
  const allThere = !result && file !== null && there !== null && left === 0;
  const finished = result !== null && result.waiting === 0;

  return (
    <Dialog
      open
      onClose={close}
      chrome="bar"
      title={say("Bring in a calendar file")}
      subtitle={file?.name}
      closeLabel={say("Close")}
      closeDisabled={running}
      widthClassName="max-w-lg"
      footer={
        running ? (
          <Button variant="secondary" onClick={stop} disabled={stopping}>
            {stopping ? say("Stopping…") : say("Stop")}
          </Button>
        ) : (
          <>
            <Button variant="tertiary" onClick={() => void another()}>
              {say("Choose another file")}
            </Button>
            {finished || !file || file.total === 0 ? (
              <Button variant="secondary" onClick={close}>
                {say("Close")}
              </Button>
            ) : (
              <Button variant="primary" onClick={() => void start()} disabled={!target || allThere}>
                {result
                  ? say("Go on")
                  : allThere
                    ? say("Add")
                    : sayCount(left, "Add {n} event", "Add {n} events", { n: formatNumber(left) })}
              </Button>
            )}
          </>
        )
      }
    >
      <div className="space-y-4 text-sm text-ink">
        {"error" in picked && (
          <Callout tone="danger" live>
            {said(picked.error)}
          </Callout>
        )}
        {file && !result && <InFile file={file} />}
        {file && file.total > 0 && !finished && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ink3">{say("Add to")}</span>
            <CalendarPicker
              targets={targets}
              value={calendarId ?? ""}
              onChange={setCalendarId}
              privateDraft={false}
              hidden={hidden}
              colorOf={colorOf}
              shapeOf={shapeOf}
              // Once begun it goes on where it began: half a file in each of two calendars helps nobody.
              disabled={running || result !== null}
              listName={say("Calendars that can take these events")}
            />
            {!result && there !== null && there > 0 && (
              <span className="text-xs text-ink3">
                {there >= file.total
                  ? say("All of them are in it already.")
                  : sayCount(
                      there,
                      "{n} is in it already and is left alone.",
                      "{n} are in it already and are left alone.",
                      { n: formatNumber(there) },
                    )}
              </span>
            )}
          </div>
        )}
        {running && file && (
          <div className="space-y-1">
            <Progress
              value={file.total > 0 ? done / file.total : null}
              label={say("Adding the events")}
              valueText={say("{done} of {total}", { done, total: file.total })}
            />
            <p className="text-xs text-ink3">
              {say("{done} of {total}", {
                done: formatNumber(done),
                total: formatNumber(file.total),
              })}
            </p>
          </div>
        )}
        <div role="status" className="space-y-3">
          {!running && result && <Came result={result} />}
        </div>
        {!running && error && (
          <Callout tone="danger" live>
            {said(error)}
          </Callout>
        )}
      </div>
    </Dialog>
  );
}

/** What is in the file, and what of it won't come along. */
function InFile({ file }: { file: CalendarFile }) {
  const more = file.total - file.events.length;
  return (
    <>
      {file.total === 0 ? (
        <p>{say("There are no events in this file that PM can bring in.")}</p>
      ) : (
        <div>
          <p>
            {sayCount(file.total, "{n} event in this file:", "{n} events in this file:", {
              n: formatNumber(file.total),
            })}
          </p>
          <ul
            // A list longer than its box is scrolled with the keyboard too.
            tabIndex={0}
            aria-label={say("Events in the file")}
            className="mt-2 max-h-56 divide-y divide-border overflow-y-auto rounded-[var(--radius-sm)] border border-border"
          >
            {file.events.map((event, i) => (
              <li key={i} className="px-3 py-1.5">
                <span className="block truncate">{event.title.trim() || say("(no title)")}</span>
                <span className="block text-xs text-ink3">
                  {whenOf(event)}
                  {event.changed > 0 &&
                    ` · ${sayCount(event.changed, "{n} date changed", "{n} dates changed")}`}
                </span>
              </li>
            ))}
            {more > 0 && (
              <li className="px-3 py-1.5 text-xs text-ink3">
                {sayCount(more, "and {n} more", "and {n} more", { n: formatNumber(more) })}
              </li>
            )}
          </ul>
        </div>
      )}
      {file.with_guests > 0 && (
        <p className="text-xs text-ink3">
          {sayCount(
            file.with_guests,
            "{n} event has guests. They aren't brought along, and nobody is emailed.",
            "{n} events have guests. They aren't brought along, and nobody is emailed.",
          )}
        </p>
      )}
      {file.unknown_zones > 0 && (
        <Callout tone="warning">
          {sayCount(
            file.unknown_zones,
            "{n} event names a time zone PM doesn't know, so its time is taken as yours. Check it afterwards.",
            "{n} events name a time zone PM doesn't know, so their times are taken as yours. Check them afterwards.",
          )}
        </Callout>
      )}
      {file.cut_short && (
        <Callout tone="warning">
          {say(
            "The file stops in the middle or is very long, so some of its events may be missing.",
          )}
        </Callout>
      )}
      {file.left_out_total > 0 && (
        <div>
          <p>
            {sayCount(file.left_out_total, "{n} can't be brought in:", "{n} can't be brought in:")}
          </p>
          <Reasons
            items={file.left_out.map((l) => ({ title: l.title, why: whyText(l.why) }))}
            total={file.left_out_total}
          />
        </div>
      )}
    </>
  );
}

/** What became of it. */
function Came({ result }: { result: FileBroughtIn }) {
  return (
    <>
      {result.problem && <Callout tone="warning">{said(result.problem)}</Callout>}
      <p>
        {sayCount(result.added, "{n} event added.", "{n} events added.", {
          n: formatNumber(result.added),
        })}
        {result.there > 0 &&
          ` ${sayCount(result.there, "{n} was there already.", "{n} were there already.", {
            n: formatNumber(result.there),
          })}`}
        {result.waiting > 0 &&
          ` ${sayCount(result.waiting, "{n} is still to do.", "{n} are still to do.", {
            n: formatNumber(result.waiting),
          })}`}
      </p>
      {result.not_added_total > 0 && (
        <div>
          <p>
            {sayCount(
              result.not_added_total,
              "{n} wasn't added, or not whole:",
              "{n} weren't added, or not whole:",
            )}
          </p>
          <Reasons
            items={result.not_added.map((n) => ({ title: n.title, why: said(n.why) }))}
            total={result.not_added_total}
          />
        </div>
      )}
    </>
  );
}
