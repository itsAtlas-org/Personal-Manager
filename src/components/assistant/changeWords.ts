// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a change of the assistant's reads on the page (#1445): one line that says what happens, and what is
// different. The same words for a change that waits and for one in the log, in its own tense.

import { formatDateOnly } from "../../lib/format";
import { MILESTONE_STATUSES } from "../../kit/lib/milestoneStatus";
import { TASK_STATUS_LABEL } from "../../lib/tasks";
import type { AssistantEntry, AssistantField } from "../../lib/types";
import { quoteName } from "../mods/modText";

/** The words before the thing's name: [while it waits, once it is done]. */
function verbs(entry: AssistantEntry): [string, string] {
  const { change } = entry;
  switch (change.kind) {
    case "add_task":
      return ["Add the task", "Added the task"];
    case "edit_task": {
      const onlyMoved = entry.fields.every((f) => f.name.startsWith("do_") || f.name === "parked");
      return onlyMoved ? ["Move", "Moved"] : ["Change", "Changed"];
    }
    case "task_status":
      if (change.status === "done") return ["Tick off", "Ticked off"];
      return change.status === "doing" ? ["Start", "Started"] : ["Open again", "Opened again"];
    case "delete_task":
      return ["Delete the task", "Deleted the task"];
    case "milestone_status":
    case "milestone_date":
      return ["Change the milestone", "Changed the milestone"];
    case "quiet_milestone":
    case "quiet_flag":
      return ["Put off the reminder about", "Put off the reminder about"];
    case "resolve_flag":
      return ["Mark as done", "Marked as done"];
  }
}

export const verb = (entry: AssistantEntry) =>
  verbs(entry)[entry.state === "applied" || entry.state === "undone" ? 1 : 0];

const LABEL: Record<string, string> = {
  title: "Title",
  status: "Progress",
  project: "Project",
  milestone_id: "Milestone",
  do_start: "Do on",
  do_end: "Until",
  due_date: "Date",
  deadline: "Deadline",
  deadline_from: "Deadline follows",
  deadline_kind: "Deadline is",
  parked: "Set aside",
  quiet_until: "Quiet until",
  why: "Why",
};

const FOLLOWS: Record<string, string> = {
  date: "its own date",
  milestone: "the milestone",
  event: "the event",
};

const STATUS: Record<string, string> = {
  ...TASK_STATUS_LABEL,
  ...Object.fromEntries(MILESTONE_STATUSES.map((s) => [s.value, s.label])),
};

function value(name: string, raw: string | null): string {
  if (raw === null) return "none";
  if (/^\d{4}-\d\d-\d\d$/.test(raw)) return formatDateOnly(raw);
  if (name === "status") return STATUS[raw] ?? raw;
  if (name === "parked") return raw === "true" ? "yes" : "no";
  if (name === "deadline_from") return FOLLOWS[raw] ?? raw;
  if (name === "deadline_kind") return raw === "hard" ? "fixed" : "a date to aim for";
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

export const isWhole = (entry: AssistantEntry) =>
  entry.change.kind === "add_task" || entry.change.kind === "delete_task";

/** Where it came from, for the log. */
export function origin(entry: AssistantEntry): string {
  switch (entry.origin.from) {
    case "focus":
      return entry.said ? `You asked: “${entry.said}”` : "You asked";
    case "chat":
      return "From a chat";
    case "notice":
      return "PM noticed it";
    case "app":
      return entry.said ? `Suggested by the app ${quoteName(entry.said)}` : "Suggested by an app";
    default:
      return entry.said || "The assistant's idea";
  }
}
