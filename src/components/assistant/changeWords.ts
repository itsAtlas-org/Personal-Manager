// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a change of the assistant's reads on the page (#1445): one line that says what happens, and what is
// different. The same words for a change that waits and for one in the log, in its own tense.

import { formatDateOnly } from "../../lib/format";
import { MILESTONE_STATUSES } from "../../kit/lib/milestoneStatus";
import { TASK_STATUS_LABEL } from "../../lib/tasks";
import type {
  AssistantEntry,
  AssistantField,
  CalendarEvent,
  MemoryKind,
  SeenTimes,
} from "../../lib/types";
import { whenText } from "../calendar/parts/whenText";
import { modText, quoteName } from "../mods/modText";
import { say, sayAs } from "../../kit/lib/words";

/** The words before the thing's name: [while it waits, once it is done]. */
function verbs(entry: AssistantEntry): [string, string] {
  const { change } = entry;
  switch (change.kind) {
    case "add_task":
      return [say("Add the task"), say("Added the task")];
    case "edit_task": {
      const onlyMoved = entry.fields.every((f) => f.name.startsWith("do_") || f.name === "parked");
      return onlyMoved ? [say("Move"), say("Moved")] : [say("Change"), say("Changed")];
    }
    case "task_status":
      if (change.status === "done") return [say("Tick off"), say("Ticked off")];
      return change.status === "doing"
        ? [sayAs("a task", "Start"), say("Started")]
        : [sayAs("a task", "Open again"), say("Opened again")];
    case "delete_task":
      return [say("Delete the task"), say("Deleted the task")];
    case "add_milestone":
      return [say("Add the milestone"), say("Added the milestone")];
    case "milestone_label":
    case "milestone_status":
    case "milestone_date":
      return [say("Change the milestone"), say("Changed the milestone")];
    case "quiet_milestone":
    case "quiet_flag":
      return [say("Put off the reminder about"), say("Put off the reminder about")];
    case "resolve_flag":
      return [say("Mark as done"), say("Marked as done")];
    case "add_memory":
      return [say("Remember"), say("PM remembers")];
    case "edit_memory":
    case "replace_memory":
      return [say("Change what PM remembers:"), say("Changed what PM remembers:")];
    case "move_event":
      return [say("Move the event"), say("Moved the event")];
    case "add_event":
      return [say("Add the event"), say("Added the event")];
    case "move_thing":
      return [say("Move"), say("Moved")];
    case "pause_thing":
      return change.paused
        ? [say("Pause"), say("Paused")]
        : [say("Go on with"), say("Went on with")];
  }
}

const wasDecided = (entry: AssistantEntry) => entry.state === "applied" || entry.state === "undone";

/** Done, and not only said yes to: a mod makes its changes itself, when it is open. */
const wasMade = (entry: AssistantEntry) =>
  wasDecided(entry) && (entry.carrier === null || entry.carrier.how === "made");

export const verb = (entry: AssistantEntry) => verbs(entry)[wasMade(entry) ? 1 : 0];

const LABEL: Record<string, string> = {
  title: say("Title"),
  label: say("Name"),
  status: say("Progress"),
  project: say("Project"),
  milestone_id: say("Milestone"),
  do_start: say("Do on"),
  do_end: say("Until"),
  due_date: say("Date"),
  day: say("Date"),
  next: say("Comes up next"),
  paused: say("On hold"),
  deadline: say("Deadline"),
  deadline_from: say("Deadline follows"),
  deadline_kind: say("Deadline is"),
  parked: say("Set aside"),
  quiet_until: say("Quiet until"),
  why: say("Why"),
  value: say("PM remembers"),
  kind: say("Kind"),
  person_id: say("About"),
  condition: say("Only when"),
  starts_on: say("From"),
  ends_on: say("Until"),
  tasks: say("Tasks that belong to it"),
};

const FOLLOWS: Record<string, string> = {
  date: say("its own date"),
  milestone: say("the milestone"),
  event: say("the event"),
};

const STATUS: Record<string, string> = {
  ...TASK_STATUS_LABEL,
  ...Object.fromEntries(MILESTONE_STATUSES.map((s) => [s.value, s.label])),
};

/** What sort of thing PM remembers. */
export const MEMORY_KIND: Record<MemoryKind, string> = {
  preference: say("Preference"),
  fact: say("Fact"),
  decision: say("Decision"),
  plan: say("Plan"),
};

function value(name: string, raw: string | null): string {
  if (raw === null) return say("none");
  if (/^\d{4}-\d\d-\d\d$/.test(raw)) return formatDateOnly(raw);
  if (name === "status") return STATUS[raw] ?? raw;
  if (name === "kind") return MEMORY_KIND[raw as MemoryKind] ?? raw;
  if (name === "parked" || name === "paused") return raw === "true" ? say("yes") : say("no");
  if (name === "deadline_from") return FOLLOWS[raw] ?? raw;
  if (name === "deadline_kind") return raw === "hard" ? say("fixed") : say("a date to aim for");
  return raw;
}

export interface Fact {
  label: string;
  /** Null where there was nothing before, or the whole thing is new or going. */
  from: string | null;
  to: string;
}

/** The differences worth a line. A new or deleted thing has values, not differences. */
export function facts(fields: AssistantField[], whole: boolean): Fact[] {
  return fields
    .filter((f) => f.name in LABEL)
    .map((f) => ({
      label: LABEL[f.name],
      from: whole || f.from === null ? null : value(f.name, f.from),
      to: value(f.name, whole ? (f.to ?? f.from) : f.to),
    }));
}

/** It names what it is about in a mod, whose change PM only asks for. */
export const inMod = (entry: AssistantEntry): Fact[] =>
  entry.carrier ? [{ label: say("In the mod"), from: null, to: modText(entry.carrier.name) }] : [];

/** Nothing came of it: the mod had moved on. */
export const cameToNothing = (entry: AssistantEntry) =>
  entry.carrier?.how === "moved" || entry.carrier?.how === "gone";

/** How far the mod is with a change the person said yes to, where that isn't simply done. */
export function carried(entry: AssistantEntry): string | null {
  const { carrier } = entry;
  if (!carrier || !wasDecided(entry)) return null;
  const mod = modText(carrier.name);
  const back = entry.state === "undone";
  switch (carrier.how) {
    case "made":
      return null;
    case "moved":
      return say("It was changed in {mod} meanwhile, so PM left it as it is.", { mod });
    case "gone":
      return say("{mod} doesn't have it any more, so nothing was changed.", { mod });
    case "off":
      return back
        ? say("{mod} is switched off. It takes this back once it is on and open.", { mod })
        : say("{mod} is switched off. It does this once it is on and open.", { mod });
    default:
      return back
        ? say("{mod} takes this back the next time it is open.", { mod })
        : say("{mod} does this the next time it is open.", { mod });
  }
}

/** It is about an event of the calendar, which only the Calendar tab changes. */
export const isEvent = (entry: AssistantEntry) =>
  entry.change.kind === "move_event" || entry.change.kind === "add_event";

/** When the event is, in the Calendar's own words. */
export function eventFacts({ change }: AssistantEntry): Fact[] {
  const when = (at: SeenTimes) => whenText(at as CalendarEvent);
  if (change.kind === "add_event") return [{ label: say("When"), from: null, to: when(change.at) }];
  if (change.kind !== "move_event") return [];
  const which = { following: say("this one and those after it"), all: say("all of them") };
  return [
    { label: say("When"), from: when(change.from), to: when(change.to) },
    ...(change.scope ? [{ label: say("Which"), from: null, to: which[change.scope] }] : []),
  ];
}

export const isWhole = (entry: AssistantEntry) =>
  ["add_task", "add_milestone", "add_memory", "delete_task"].includes(entry.change.kind);

/** It is about what PM remembers of the person, which Teach lists. */
export const isMemory = (entry: AssistantEntry) =>
  ["add_memory", "edit_memory", "replace_memory"].includes(entry.change.kind);

/** PM keeps something of its own accord that it didn't have: the person may say that it isn't about them. */
export const isNewMemory = (entry: AssistantEntry) =>
  entry.change.kind === "add_memory" || entry.change.kind === "replace_memory";

/** What the prompt is headed with: what would happen to what PM stores, or what did. */
export function heading(entries: AssistantEntry[]): string {
  const waits = entries.filter((e) => e.state === "proposed");
  const made = entries.filter((e) => e.state === "applied");
  const of = waits.length > 0 ? waits : made;
  // A mod makes its changes itself. Until it did, nothing here says that it is done.
  const byMod = entries.filter((e) => e.carrier !== null && !wasMade(e));
  if (waits.length === 0 && byMod.length > 0)
    return byMod.every(cameToNothing) ? say("Nothing was changed") : say("Not changed yet");
  if (of.length === 0) return say("Undone");
  const adds = of.every((e) => e.change.kind.startsWith("add_"));
  const deletes = of.every((e) => e.change.kind === "delete_task");
  if (waits.length > 0)
    return adds ? say("Save in PM?") : deletes ? say("Delete in PM?") : say("Change in PM?");
  return adds ? say("Saved in PM") : deletes ? say("Deleted in PM") : say("Changed in PM");
}

/** Where it came from, for the log. */
export function origin(entry: AssistantEntry): string {
  switch (entry.origin.from) {
    case "focus":
      return entry.said ? say("You asked: “{said}”", { said: entry.said }) : say("You asked");
    case "chat":
      return say("From a chat");
    case "import":
      return say("From another AI's memory");
    case "profile":
      return say("From what PM had learned earlier");
    case "notice":
      return say("PM noticed it");
    case "noticed":
      return entry.origin.conversation === null
        ? say("You typed it in the Focus box")
        : say("You said it in a chat");
    case "app":
      // One it made itself, or one it suggested that the person said yes to: the log can't tell them apart.
      return wasDecided(entry)
        ? entry.said
          ? say("From the app {said}", { said: quoteName(entry.said) })
          : say("From an app")
        : entry.said
          ? say("Suggested by the app {said}", { said: quoteName(entry.said) })
          : say("Suggested by an app");
    default:
      return entry.said || say("The assistant's idea");
  }
}
