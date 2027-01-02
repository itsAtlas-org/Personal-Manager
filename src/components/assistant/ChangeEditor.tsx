// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Edit, then approve" (#1445): the few things of a waiting change a person would put right. It rewrites
// the suggestion and changes nothing else; the yes still comes after.

import { useEffect, useState } from "react";
import { MILESTONE_STATUSES } from "../../kit/lib/milestoneStatus";
import { listProjects, reviseAssistantChange } from "../../lib/ipc";
import type {
  AssistantChange,
  AssistantClear,
  AssistantEntry,
  MilestoneStatus,
} from "../../lib/types";
import { DateField } from "../DateField";
import { Button, Callout, Field, Input, Select } from "../ui";
import { say } from "../../kit/lib/words";

/** The kinds that have something to edit; the others are a yes or a no. */
export const canEdit = ({ change }: AssistantEntry) =>
  [
    "add_task",
    "edit_task",
    "milestone_status",
    "milestone_date",
    "add_memory",
    "edit_memory",
    "replace_memory",
    "move_thing",
  ].includes(change.kind);

interface Values {
  title: string;
  project: string;
  doOn: string;
  deadline: string;
}

/** `change` with what the person made of it. What they left alone stays as the assistant had it, so an
 *  edit of a task still leaves the rest of the task as it is. */
function rewritten(change: AssistantChange, was: Values, now: Values): AssistantChange {
  if (change.kind === "add_task") {
    return {
      ...change,
      title: now.title,
      project: now.project || null,
      // A milestone is its own project's.
      milestone_id: now.project === was.project ? change.milestone_id : null,
      do_start: now.doOn || null,
      do_end: now.doOn === was.doOn ? change.do_end : null,
      deadline: now.deadline || null,
    };
  }
  if (change.kind !== "edit_task") return change;
  const next = { ...change, clear: [...change.clear] };
  const put = (key: "project" | "do_start" | "deadline", name: AssistantClear, value: string) => {
    next[key] = value || null;
    next.clear = next.clear.filter((c) => c !== name);
    if (!value) next.clear.push(name);
  };
  if (now.title !== was.title) next.title = now.title;
  if (now.project !== was.project) put("project", "project", now.project);
  if (now.doOn !== was.doOn) {
    put("do_start", "do_date", now.doOn);
    next.do_end = null;
  }
  if (now.deadline !== was.deadline) put("deadline", "deadline", now.deadline);
  return next;
}

export function ChangeEditor({
  entry,
  onSaved,
  onCancel,
}: {
  entry: AssistantEntry;
  onSaved: (entry: AssistantEntry) => void;
  onCancel: () => void;
}) {
  const { change, becomes } = entry;
  const text = (key: string) => String(becomes?.[key] ?? "");
  const [was] = useState<Values>(() => ({
    title: text("title"),
    project: text("project"),
    doOn: text("do_start"),
    deadline: text("deadline"),
  }));
  const [now, setNow] = useState(was);
  const [status, setStatus] = useState(text("status") as MilestoneStatus);
  const [date, setDate] = useState(text("due_date") || text("day") || text("next"));
  const [projects, setProjects] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [value, setValue] = useState(text("value"));
  const [condition, setCondition] = useState(text("condition"));
  const [endsOn, setEndsOn] = useState(text("ends_on"));
  const isNew = change.kind === "add_memory" || change.kind === "replace_memory";
  const isMemory = isNew || change.kind === "edit_memory";
  const isTask = change.kind === "add_task" || change.kind === "edit_task";
  const set = (part: Partial<Values>) => setNow((v) => ({ ...v, ...part }));

  useEffect(() => {
    if (!isTask) return;
    let here = true;
    listProjects()
      .then((p) => here && setProjects(p))
      .catch(() => {});
    return () => {
      here = false;
    };
  }, [isTask]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const next =
        change.kind === "milestone_status"
          ? { ...change, status }
          : change.kind === "milestone_date"
            ? { ...change, date }
            : change.kind === "add_memory" || change.kind === "replace_memory"
              ? { ...change, value, condition: condition || null, ends_on: endsOn || null }
              : change.kind === "edit_memory"
                ? { ...change, value, ends_on: endsOn || null }
                : change.kind === "move_thing"
                  ? { ...change, day: date }
                  : rewritten(change, was, now);
      onSaved(await reviseAssistantChange(entry.id, next));
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-3"
      aria-label={say("Edit {about}", { about: entry.about })}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {isTask && (
        <>
          <Field label={say("Title")} className="min-w-48 flex-1">
            {(a11y) => (
              <Input
                {...a11y}
                className="h-9"
                value={now.title}
                onChange={(e) => set({ title: e.target.value })}
              />
            )}
          </Field>
          <Field label={say("Project")}>
            {(a11y) => (
              <Select
                {...a11y}
                className="h-9"
                value={now.project}
                onChange={(e) => set({ project: e.target.value })}
              >
                <option value="">{say("No project")}</option>
                {[...new Set([was.project, ...projects])].filter(Boolean).map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={say("Do on")}>
            {(a11y) => (
              <DateField
                id={a11y.id}
                className="h-9 px-3 text-sm"
                ariaLabel={say("Do on")}
                value={now.doOn}
                onCommit={(doOn) => set({ doOn })}
              />
            )}
          </Field>
          <Field label={say("Deadline")}>
            {(a11y) => (
              <DateField
                id={a11y.id}
                className="h-9 px-3 text-sm"
                ariaLabel={say("Deadline")}
                value={now.deadline}
                onCommit={(deadline) => set({ deadline })}
              />
            )}
          </Field>
        </>
      )}
      {change.kind === "milestone_status" && (
        <Field label={say("Progress")}>
          {(a11y) => (
            <Select
              {...a11y}
              className="h-9"
              value={status}
              onChange={(e) => setStatus(e.target.value as MilestoneStatus)}
            >
              {MILESTONE_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {(change.kind === "milestone_date" || change.kind === "move_thing") && (
        <Field label={say("Date")}>
          {(a11y) => (
            <DateField
              id={a11y.id}
              className="h-9 px-3 text-sm"
              ariaLabel={say("Date")}
              clearable={false}
              value={date}
              onCommit={setDate}
            />
          )}
        </Field>
      )}
      {isMemory && (
        <>
          <Field label={say("What PM should remember")} className="min-w-48 flex-1">
            {(a11y) => (
              <Input
                {...a11y}
                className="h-9"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            )}
          </Field>
          {text("condition") && isNew && (
            <Field label={say("Only when")}>
              {(a11y) => (
                <Input
                  {...a11y}
                  className="h-9"
                  value={condition}
                  onChange={(e) => setCondition(e.target.value)}
                />
              )}
            </Field>
          )}
          <Field label={say("Until")}>
            {(a11y) => (
              <DateField
                id={a11y.id}
                className="h-9 px-3 text-sm"
                ariaLabel={say("Until")}
                clearable={isNew}
                value={endsOn}
                onCommit={setEndsOn}
              />
            )}
          </Field>
        </>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {say("Save")}
        </Button>
        <Button type="button" size="sm" variant="tertiary" disabled={busy} onClick={onCancel}>
          {say("Cancel")}
        </Button>
      </div>
      {error && <Callout className="w-full">{error}</Callout>}
    </form>
  );
}
