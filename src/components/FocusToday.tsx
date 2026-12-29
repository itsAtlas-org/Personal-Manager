// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Focus tab's "Today's tasks" panel: the Agenda's Today list (the Runway's Today column) on the
// home screen, under the briefing, so the day reads briefing, then today's work, then the rest.
//
// It is the Runway's own model, not a second one: `todayCards` runs `placeCards` over the default
// columns and keeps the Today column, so what is planned or due today, what rolled forward and which
// milestones are late can never differ between Focus and the Agenda. The panel reads the same lists
// CalendarView reads (tasks, stacks, milestones, archived projects), again on every
// `tasks://changed`, and writes only through the task IPC: the tick, and the one TaskEditor every task
// surface opens. Nothing here needs a calendar account.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  changeTaskStatus,
  listAllMilestones,
  listArchivedProjects,
  listTasks,
  listTaskStacks,
  onTasksChanged,
} from "../lib/ipc";
import { useAgendaHideDone, writeAgendaHideDone } from "../lib/calendarPrefs";
import { dayKey, parseLocal, startOfDay } from "../lib/calendar-layout";
import { milestoneDone, todayCards, type TodayCard } from "../lib/runway";
import { runMutation } from "../lib/runMutation";
import { subscribeUntilCleanup } from "../lib/subscribe";
import { deadlineInfo, TONE_CLASS } from "../lib/tasks";
import type { Milestone, Task, TaskInput, TaskStack, TaskStatus } from "../lib/types";
import { useNowTick } from "../lib/useNowTick";
import {
  DeadlineChip,
  MadeByChip,
  ProjectChip,
  StackChip,
  TaskStatusButton,
} from "../kit/tasks/TaskBits";
import { newTaskDefaults, rolledWords } from "./calendar/views/runwayLogic";
import { TaskEditor } from "./tasks/TaskEditor";
import { Button, Callout, cn } from "./ui";

/** What the panel is drawn from: CalendarView's task inputs. */
interface TodayData {
  tasks: Task[];
  stacks: TaskStack[];
  milestones: Milestone[];
  archived: ReadonlySet<string>;
}

/** Today's lists, read the way CalendarView reads them: all together, only the newest read applied,
 *  each list keeping its last good value when its own read fails, and read again on every task
 *  change and when the window comes back. The last good read lives with the mounted panel, not the
 *  session: task titles are personal, so a locked or switched vault must not paint the last one's
 *  before the mount read lands (one empty frame on a revisit is the price). `today` is this
 *  computer's day, as on the Runway, and turns over at midnight while the tab is open. `failed` is a
 *  first read that brought no tasks. */
function useTodayTasks(): {
  data: TodayData | null;
  failed: boolean;
  today: Date;
  reload: () => void;
} {
  const [data, setData] = useState<TodayData | null>(null);
  const last = useRef<TodayData | null>(null);
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const reads = useRef(0);
  const load = useCallback(async () => {
    const n = ++reads.current;
    const [tasks, stacks, milestones, archived] = await Promise.all([
      listTasks(null).catch(() => null),
      listTaskStacks().catch(() => null),
      listAllMilestones().catch(() => null),
      listArchivedProjects().catch(() => null),
    ]);
    if (!alive.current || n !== reads.current) return;
    const prev = last.current;
    setFailed(tasks === null && prev === null);
    if (tasks === null && prev === null) return;
    const next: TodayData = {
      tasks: tasks ?? prev?.tasks ?? [],
      stacks: stacks ?? prev?.stacks ?? [],
      milestones: milestones ?? prev?.milestones ?? [],
      archived: archived ? new Set(archived) : (prev?.archived ?? new Set()),
    };
    last.current = next;
    setData(next);
  }, []);

  useEffect(() => {
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);
  useEffect(() => subscribeUntilCleanup(() => onTasksChanged(() => void load())), [load]);

  // Keyed on the day, not the minute tick, so the model is rebuilt only when the date turns.
  const now = useNowTick();
  const todayKey = dayKey(startOfDay(now));
  const today = useMemo(() => parseLocal(todayKey, true) ?? startOfDay(new Date()), [todayKey]);
  return { data, failed, today, reload: () => void load() };
}

/** The task the editor is open on, or a new one's starting values (from + New task). */
type Editing = { task: Task } | { defaults: Partial<TaskInput> } | null;

export function FocusToday({ onOpenProject }: { onOpenProject?: (project: string) => void }) {
  const { data, failed, today, reload } = useTodayTasks();
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState<string | null>(null);
  // The Agenda's own Show done, by its own rule: what is ticked off while it hides stays, struck
  // through, until you come back to the tab, so nothing goes from under the pointer.
  const hideDone = useAgendaHideDone();
  const [cutoff, setCutoff] = useState(() => ({ hideDone, at: new Date() }));
  if (cutoff.hideDone !== hideDone) setCutoff({ hideDone, at: new Date() });
  const cards = useMemo(
    () =>
      data
        ? todayCards({
            tasks: data.tasks,
            stacks: data.stacks,
            milestones: data.milestones,
            archived: data.archived,
            today,
            hideDoneBefore: hideDone ? cutoff.at : null,
          })
        : null,
    [data, today, hideDone, cutoff],
  );
  const stackById = useMemo(() => new Map((data?.stacks ?? []).map((s) => [s.id, s])), [data]);
  // The tick is the Runway's: it steps to do, doing, done, and the `tasks://changed` that follows
  // redraws every surface, this one included.
  const setStatus = (task: Task, next: TaskStatus) =>
    void runMutation(() => changeTaskStatus(task.id, next), setError);

  const row = (card: TodayCard) =>
    card.kind === "milestone" ? (
      <MilestoneRow
        key={`milestone:${card.milestone.id}`}
        milestone={card.milestone}
        today={today}
        onOpenProject={onOpenProject}
      />
    ) : (
      <TaskRow
        key={`task:${card.task.id}`}
        task={card.task}
        rolled={rolledWords(card)}
        stack={card.task.stack_id === null ? undefined : stackById.get(card.task.stack_id)}
        today={today}
        onStatus={(next) => setStatus(card.task, next)}
        onEdit={() => setEditing({ task: card.task })}
        onOpenProject={onOpenProject}
      />
    );

  const rows = cards ? [...cards.foreground, ...cards.background] : [];
  const empty = cards !== null && rows.length === 0;
  const anyDone = rows.some((c) =>
    c.kind === "milestone" ? milestoneDone(c.milestone) : c.task.status === "done",
  );
  return (
    <section className="pm-sec pm-today mb-6" data-help="focus-today">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="pm-h2">Today's tasks</h2>
        <Button
          variant="tertiary"
          size="sm"
          onClick={() => setEditing({ defaults: newTaskDefaults(today) })}
          title="Add a task planned for today"
        >
          + New task
        </Button>
      </div>
      {error && (
        <Callout as="p" className="mb-2">
          {error}
        </Callout>
      )}
      {failed && (
        <div className="flex items-center gap-2">
          <p className="text-sm text-ink2">Couldn't read your tasks.</p>
          <Button variant="tertiary" size="sm" onClick={reload}>
            Try again
          </Button>
        </div>
      )}
      {empty && cards.hidden > 0 && <p className="text-sm text-ink2">All done for today.</p>}
      {empty && cards.hidden === 0 && (
        <>
          <p className="text-sm text-ink2">Nothing planned for today.</p>
          <p className="text-sm text-ink3">Use + New task to add one.</p>
        </>
      )}
      {cards && cards.foreground.length > 0 && (
        <ul className="pm-rows pm-ruled flex flex-col gap-1">{cards.foreground.map(row)}</ul>
      )}
      {cards && cards.background.length > 0 && (
        <>
          <p className="mb-1 mt-3 text-xs font-semibold text-ink3">In the background</p>
          <ul
            className="pm-rows pm-ruled flex flex-col gap-1"
            aria-label="Today's tasks in the background"
          >
            {cards.background.map(row)}
          </ul>
        </>
      )}
      {cards && (cards.hidden > 0 || (anyDone && !hideDone)) && (
        <Button
          variant="tertiary"
          size="sm"
          className="-ml-2 mt-1"
          onClick={() => writeAgendaHideDone(!hideDone)}
          title="Also changes Show done in the Calendar's Agenda"
        >
          {hideDone ? `Show ${cards.hidden} completed` : "Hide completed"}
        </Button>
      )}
      {/* The editor every task surface opens. It saves through the task IPC, and the
          `tasks://changed` that follows redraws this list. */}
      <TaskEditor
        open={editing !== null}
        task={editing && "task" in editing ? editing.task : null}
        defaults={editing && "defaults" in editing ? editing.defaults : undefined}
        onClose={() => setEditing(null)}
      />
    </section>
  );
}

/** One task: the tick, the title (which opens the editor), and the Runway card's chips: its deadline,
 *  "planned 2d ago" when its plan rolled forward, its project, its stack and who made it. */
function TaskRow({
  task: t,
  rolled,
  stack,
  today,
  onStatus,
  onEdit,
  onOpenProject,
}: {
  task: Task;
  rolled: string | null;
  stack: TaskStack | undefined;
  today: Date;
  onStatus: (next: TaskStatus) => void;
  onEdit: () => void;
  onOpenProject?: (project: string) => void;
}) {
  const done = t.status === "done";
  const meta =
    t.effective_deadline !== null ||
    t.deadline_missing ||
    rolled !== null ||
    t.status === "doing" ||
    t.project_name !== null ||
    stack !== undefined ||
    t.madeBy !== null;
  return (
    <li className="flex items-start gap-1.5">
      <TaskStatusButton status={t.status} onCycle={onStatus} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
        <button
          type="button"
          onClick={onEdit}
          title="Edit task"
          className={cn(
            "min-w-0 break-words text-left text-sm text-ink hover:text-accent-text",
            done && "line-through opacity-60",
          )}
        >
          {t.title}
        </button>
        {meta && (
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <DeadlineChip task={t} today={today} />
            {rolled && (
              <span className="shrink-0 font-num text-[0.6875rem] text-st-look">{rolled}</span>
            )}
            {t.status === "doing" && (
              <span className="shrink-0 text-[0.6875rem] text-accent-text">doing</span>
            )}
            {t.project_name && <ProjectChip project={t.project_name} onOpen={onOpenProject} />}
            {stack && <StackChip stack={stack} />}
            <MadeByChip made={t.madeBy} />
          </div>
        )}
      </div>
    </li>
  );
}

/** A milestone due today, or late: read-only, as on the Runway. Its name opens its project. */
function MilestoneRow({
  milestone: m,
  today,
  onOpenProject,
}: {
  milestone: Milestone;
  today: Date;
  onOpenProject?: (project: string) => void;
}) {
  const met = milestoneDone(m);
  const info = m.due_date ? deadlineInfo(m.due_date.slice(0, 10), "hard", today, met) : null;
  return (
    <li className="flex items-center gap-1.5 py-0.5 pl-1">
      <button
        type="button"
        onClick={() => onOpenProject?.(m.project_name)}
        title={`Open ${m.project_name}`}
        className={cn(
          "min-w-0 flex-1 break-words text-left text-sm text-ink2 hover:text-ink",
          met && "line-through opacity-60",
        )}
      >
        <span aria-hidden="true">◆ </span>
        {m.label} · {m.project_name}
      </button>
      <MadeByChip made={m.madeBy} />
      {info && (
        <span className={cn("shrink-0 font-num text-[0.6875rem]", TONE_CLASS[info.tone])}>
          {info.text}
        </span>
      )}
    </li>
  );
}
