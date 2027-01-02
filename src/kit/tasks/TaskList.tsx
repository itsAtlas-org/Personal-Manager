// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The live task list (PA-1): the project page's Tasks panel and the pinboard Task list widget are
// both this. It keeps no copy of its own: it reads `listTasks` on mount, on window focus and on
// every `tasks://changed` (fired after any task write, from any surface), so ticking a task here
// ticks it on the Runway and the calendar too.
//
// Open tasks lead, in the one global order (↑/↓ reorder them within it) unless the host offers a
// sort (the pinboard card does, and stores the choice on the card), which orders the open and
// parked tasks alike; done ones stay most recently finished first. Parked and done sit under folds
// that start closed. Below Standard depth the list is a plain summary with no controls, as the
// milestones panel is.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import type { Task, TaskStack } from "../../lib/types";
import { useDepth } from "../design/depth";
import { startOfDay } from "../lib/calendar-layout";
import { openContextMenu, wantsAppMenu } from "../lib/contextMenu";
import { runMutation } from "../lib/runMutation";
import { subscribeUntilCleanup } from "../lib/subscribe";
import {
  compareTasks,
  deadlineInfo,
  deadlineKindOf,
  DEFAULT_TASK_SORT,
  isOpen,
  sortTasks,
  TASK_SORTS,
  type TaskSort,
  type TaskSortKey,
} from "../lib/tasks";
import { useNowTick } from "../lib/useNowTick";
import { type NewTask, type TaskEditTarget, useTaskData } from "../taskData";
import { Button } from "../ui/Button";
import { Callout } from "../ui/Callout";
import { Collapsible } from "../ui/Collapsible";
import { cn } from "../ui/cn";
import { DateField } from "../ui/DateField";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { DeadlineChip, MadeByChip, ProjectChip, StackChip, TaskStatusButton } from "./TaskBits";
import { taskRowMenuItems } from "./taskMenu";
import { say } from "../lib/words";

export interface TaskListProps {
  /** One project's tasks; undefined lists every task. */
  project?: string;
  /** Show tasks of archived projects too (always shown when `project` is set). */
  includeArchived?: boolean;
  /** Tighter rows, for a pinboard card. */
  compact?: boolean;
  /** A plain summary with no controls. */
  readOnly?: boolean;
  /** Each row names its project (for an all-tasks list). */
  showProject?: boolean;
  /** How the open and parked tasks are ordered. Default: the global order. */
  sort?: TaskSort;
  /** Offer the sort picker; the host keeps the choice. Absent: no picker. */
  onSortChange?: (sort: TaskSort) => void;
  /** Something more the host knows of a task, after its chips. PM's own list says who it is for; a mod's
   *  frame isn't told that (INVARIANTS.md I-40). */
  beside?: (task: Task) => ReactNode;
}

/** Done tasks, most recently finished first. */
function byCompleted(a: Task, b: Task): number {
  return (b.completed_at ?? "").localeCompare(a.completed_at ?? "") || compareTasks(a, b);
}

export function TaskList({
  project,
  includeArchived = false,
  compact = false,
  readOnly = false,
  showProject = false,
  sort = DEFAULT_TASK_SORT,
  onSortChange,
  beside,
}: TaskListProps) {
  const data = useTaskData();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [stacks, setStacks] = useState<TaskStack[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Bumped when a task made from the quick-add row's "More…" is saved, which remounts the row so
  // what was typed there doesn't linger once it has become a task.
  const [addRowKey, setAddRowKey] = useState(0);
  const { showMeta } = useDepth();
  const today = startOfDay(useNowTick());

  // A read that lands after a newer one began (a project switch, a burst of changes) is dropped,
  // so the list can't flash back to an older state.
  const seq = useRef(0);
  const reload = useCallback(() => {
    const n = ++seq.current;
    data
      .list(project ?? null)
      .then((r) => {
        if (n !== seq.current) return;
        setTasks(r.tasks);
        setStacks(r.stacks);
      })
      .catch((e) => {
        if (n === seq.current) setError(String(e));
      });
  }, [data, project]);

  useEffect(() => {
    reload();
    window.addEventListener("focus", reload);
    const off = subscribeUntilCleanup(() => data.onChanged(reload));
    return () => {
      window.removeEventListener("focus", reload);
      off();
    };
  }, [data, reload]);

  const visible = (tasks ?? []).filter(
    (t) => includeArchived || project !== undefined || !t.project_archived,
  );
  const open = sortTasks(
    visible.filter((t) => isOpen(t) && !t.parked),
    sort,
  );
  const parked = sortTasks(
    visible.filter((t) => isOpen(t) && t.parked),
    sort,
  );
  const done = visible.filter((t) => !isOpen(t)).sort(byCompleted);
  const stackById = new Map(stacks.map((s) => [s.id, s]));

  if (readOnly || !showMeta) {
    return (
      <TaskSummary loaded={tasks !== null} open={open} parked={parked} done={done} today={today} />
    );
  }

  const mutate = (fn: () => Promise<unknown>) =>
    void runMutation(async () => {
      await fn();
      reload();
    }, setError);

  const edit = (target: TaskEditTarget) =>
    data.edit(target, () => {
      if ("defaults" in target) setAddRowKey((k) => k + 1);
      reload();
    });

  const row = (t: Task, i: number, list: Task[], reorderable: boolean) => (
    <TaskRow
      key={t.id}
      task={t}
      stack={t.stack_id === null ? undefined : stackById.get(t.stack_id)}
      showProject={showProject}
      compact={compact}
      today={today}
      beside={beside}
      onCycle={(next) => mutate(() => data.setStatus(t.id, next))}
      onEdit={() => edit({ task: t })}
      // The host asks and deletes; the list only re-reads once it has.
      onRemove={data.remove ? () => data.remove?.(t, reload) : undefined}
      isFirst={i === 0}
      isLast={i === list.length - 1}
      onMove={
        reorderable
          ? (dir) => {
              const j = i + dir;
              if (j < 0 || j >= list.length) return;
              const ids = list.map((x) => x.id);
              [ids[i], ids[j]] = [ids[j], ids[i]];
              // Shown upside down, the list is the global order reversed: send it back the right
              // way up.
              if (sort.desc) ids.reverse();
              mutate(() => data.reorder(ids));
            }
          : undefined
      }
    />
  );

  return (
    // A container, so a row in a narrow panel can stack itself (TaskRow). Not on a pinboard card,
    // which is narrow by choice and keeps its one-line rows. It holds no dialog: the editor and the
    // delete question are drawn beside the list, never inside it.
    <div className={cn("flex flex-col", compact ? "gap-1" : "gap-1.5", !compact && "@container")}>
      {tasks !== null && open.length === 0 && (
        <p className="rounded-[var(--radius-sm)] border border-dashed border-border px-3 py-2 text-xs text-ink4">
          {parked.length + done.length > 0
            ? say("Nothing open right now. Add the next thing to do below.")
            : project
              ? say("No tasks for this project yet. Add one below.")
              : say("No tasks yet. Add one below, or from a project.")}
        </p>
      )}
      {onSortChange && tasks !== null && open.length + parked.length > 1 && (
        <SortPicker sort={sort} onChange={onSortChange} />
      )}
      {open.map((t, i) => row(t, i, open, sort.by === "manual"))}
      <AddTaskRow
        key={addRowKey}
        project={project}
        compact={compact}
        onAdd={(input) =>
          runMutation(async () => {
            await data.add(input);
            reload();
          }, setError)
        }
        onMore={(defaults) => edit({ defaults })}
      />
      {error && <Callout as="p">{error}</Callout>}
      {parked.length > 0 && (
        <Collapsible
          title={say("Parked")}
          meta={parked.length}
          defaultOpen={false}
          className="mt-1"
        >
          <div className={cn("flex flex-col pt-1", compact ? "gap-1" : "gap-1.5")}>
            {parked.map((t, i) => row(t, i, parked, false))}
          </div>
        </Collapsible>
      )}
      {done.length > 0 && (
        <Collapsible
          title={say("Done ({n})", { n: done.length })}
          defaultOpen={false}
          className="mt-1"
        >
          <div className={cn("flex flex-col pt-1", compact ? "gap-1" : "gap-1.5")}>
            {done.map((t, i) => row(t, i, done, false))}
          </div>
        </Collapsible>
      )}
    </div>
  );
}

/** The sort picker above a list: which order, and which way round. Arrows only in "My order", since
 *  moving a task up a list sorted by date would change nothing you could see. */
function SortPicker({ sort, onChange }: { sort: TaskSort; onChange: (sort: TaskSort) => void }) {
  const reverseLabel =
    sort.by === "alpha"
      ? sort.desc
        ? say("Z to A")
        : say("A to Z")
      : sort.by === "manual"
        ? sort.desc
          ? say("Bottom first")
          : say("Top first")
        : sort.by === "added"
          ? sort.desc
            ? say("Newest first")
            : say("Oldest first")
          : sort.desc
            ? say("Latest first")
            : say("Soonest first");
  return (
    <div className="flex items-center justify-end gap-1">
      <Select
        compact
        value={sort.by}
        aria-label={say("Sort tasks by")}
        title={say("Sort tasks by")}
        onPointerDown={(e) => e.stopPropagation()}
        onChange={(e) => onChange({ by: e.target.value as TaskSortKey, desc: sort.desc })}
        className="min-w-0 max-w-[9rem] shrink text-[0.625rem]"
      >
        {TASK_SORTS.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </Select>
      <Button
        variant="tertiary"
        size="xs"
        aria-pressed={sort.desc}
        aria-label={say("Reverse the order (now {reverseLabel})", {
          reverseLabel: reverseLabel.toLowerCase(),
        })}
        title={say("{reverseLabel}. Click to reverse.", { reverseLabel })}
        onClick={() => onChange({ by: sort.by, desc: !sort.desc })}
      >
        {sort.desc ? "↑" : "↓"}
      </Button>
    </div>
  );
}

/** The plain list shown below Standard depth: titles and deadlines, done ones struck through. */
function TaskSummary({
  loaded,
  open,
  parked,
  done,
  today,
}: {
  loaded: boolean;
  open: Task[];
  parked: Task[];
  done: Task[];
  today: Date;
}) {
  if (!loaded) return null;
  if (open.length + parked.length + done.length === 0)
    return <p className="text-xs text-ink3">{say("No tasks yet.")}</p>;
  const line = (t: Task, note?: string) => {
    const due = deadlineInfo(t.effective_deadline, deadlineKindOf(t), today, t.status === "done");
    return (
      <li key={t.id} className={t.status === "done" ? "line-through opacity-60" : ""}>
        {t.status === "doing" ? "▸ " : ""}
        {t.title}
        {due ? ` · ${due.text}` : ""}
        {note ? ` · ${note}` : ""}
      </li>
    );
  };
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-ink3">
      {open.map((t) => line(t))}
      {parked.map((t) => line(t, "parked"))}
      {done.map((t) => line(t))}
    </ul>
  );
}

function TaskRow({
  task: t,
  stack,
  showProject,
  compact,
  today,
  beside,
  onCycle,
  onEdit,
  onRemove,
  onMove,
  isFirst,
  isLast,
}: {
  task: Task;
  stack?: TaskStack;
  showProject: boolean;
  compact: boolean;
  today: Date;
  beside?: (task: Task) => ReactNode;
  onCycle: (next: Task["status"]) => void;
  onEdit: () => void;
  /** Ask to delete the task; absent where the host can't, and the menu leaves it out. */
  onRemove?: () => void;
  /** Reorder within the list; absent hides the ↑/↓ arrows. */
  onMove?: (dir: -1 | 1) => void;
  isFirst: boolean;
  isLast: boolean;
}) {
  const [whyOpen, setWhyOpen] = useState(false);
  const done = t.status === "done";
  const titleCls = cn(
    "min-w-0 break-words text-left text-xs text-ink2",
    done && "line-through opacity-60",
  );
  // One menu for the row, from a right-click anywhere on it or the Menu key / Shift+F10 on one of its
  // buttons (the row itself isn't focusable, so the key comes from the control that has focus and
  // bubbles here). The title's text stays selectable, so the fallback's Copy follows the items.
  const onMenu = (e: ReactMouseEvent) => {
    if (!wantsAppMenu(e)) return;
    openContextMenu(
      e,
      say("Task {title}", { title: t.title }),
      taskRowMenuItems(t, { onCycle, onEdit, onMove, isFirst, isLast, onRemove }),
      { withFallback: true },
    );
  };
  return (
    <div
      onContextMenu={onMenu}
      className={cn(
        "flex items-start gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface",
        compact ? "px-1.5 py-0.5" : "px-2 py-1",
        // Too narrow for title and buttons side by side (the title ran a letter a line): the title
        // keeps the line beside the tick, and the buttons go below. In rem, so large text stacks
        // sooner.
        !compact &&
          "@max-[14rem]:flex-wrap @max-[14rem]:gap-x-1 @max-[14rem]:gap-y-0 @max-[14rem]:px-1",
      )}
    >
      <TaskStatusButton status={t.status} onCycle={onCycle} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-1">
        {t.why ? (
          <button
            type="button"
            aria-expanded={whyOpen}
            title={whyOpen ? say("Hide the note") : say("Show why")}
            onClick={() => setWhyOpen(!whyOpen)}
            className={cn(titleCls, "hover:text-ink")}
          >
            {t.title}
          </button>
        ) : (
          <span className={titleCls}>{t.title}</span>
        )}
        {whyOpen && t.why && (
          <p className="whitespace-pre-wrap break-words text-xs text-ink3">{t.why}</p>
        )}
        <div
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-1",
            !compact && "@max-[14rem]:*:max-w-full @max-[14rem]:*:whitespace-normal",
          )}
        >
          <DeadlineChip task={t} today={today} />
          {t.status === "doing" && (
            <span className="shrink-0 text-[0.6875rem] text-accent-text">{say("doing")}</span>
          )}
          {showProject && t.project_name && <ProjectChip project={t.project_name} />}
          {stack && <StackChip stack={stack} />}
          <MadeByChip made={t.madeBy} />
          {!compact && t.milestone_label && t.deadline_from !== "milestone" && (
            <span
              className="max-w-[9rem] shrink-0 truncate text-[0.6875rem] text-ink4"
              title={say("Linked milestone")}
            >
              ◆ {t.milestone_label}
            </span>
          )}
          {!compact && t.event_title && t.deadline_from !== "event" && (
            <span
              className="max-w-[9rem] shrink-0 truncate text-[0.6875rem] text-ink4"
              title={say("Linked event")}
            >
              📅 {t.event_title}
            </span>
          )}
          {beside?.(t)}
        </div>
      </div>
      <div
        className={cn(
          "flex shrink-0 items-center",
          !compact && "@max-[14rem]:basis-full @max-[14rem]:flex-wrap @max-[14rem]:justify-end",
        )}
      >
        {onMove && (
          <>
            <Button
              variant="tertiary"
              size="xs"
              onClick={() => onMove(-1)}
              disabled={isFirst}
              title={say("Move up")}
              aria-label={say("Move {title} up", { title: t.title })}
            >
              ↑
            </Button>
            <Button
              variant="tertiary"
              size="xs"
              onClick={() => onMove(1)}
              disabled={isLast}
              title={say("Move down")}
              aria-label={say("Move {title} down", { title: t.title })}
            >
              ↓
            </Button>
          </>
        )}
        <Button
          variant="tertiary"
          size="xs"
          onClick={onEdit}
          title={say("Edit task")}
          aria-label={say("Edit {title}", { title: t.title })}
        >
          ✎
        </Button>
      </div>
    </div>
  );
}

/** The quick-add row at the foot of the list: a title (Enter adds) and an optional deadline, or
 *  "More…" for the full editor with what's typed so far. */
function AddTaskRow({
  project,
  compact,
  onAdd,
  onMore,
}: {
  project?: string;
  compact: boolean;
  onAdd: (input: NewTask) => Promise<boolean>;
  onMore: (defaults: NewTask) => void;
}) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const defaults = (): NewTask => ({
    project: project ?? null,
    title: title.trim(),
    deadline: date || null,
  });

  async function add() {
    if (!title.trim() || busy) return;
    setBusy(true);
    const ok = await onAdd(defaults());
    if (ok) {
      setTitle("");
      setDate("");
    }
    setBusy(false);
  }

  // flex-wrap + min-w-0 basis, as the milestone add row: the date drops to its own line when the
  // panel is narrow rather than forcing a sideways scroll.
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input
        value={title}
        aria-label={say("New task")}
        maxLength={500}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void add();
        }}
        placeholder={say("New task")}
        className={cn("min-w-0 flex-1 basis-28 text-xs", compact ? "h-6" : "h-7")}
      />
      <DateField
        value={date}
        onCommit={setDate}
        ariaLabel={say("New task deadline")}
        title={say("Deadline (optional)")}
        wrapperClassName="min-w-0 flex-1 basis-24"
        className={cn("px-1.5 text-xs", compact ? "h-6" : "h-7")}
      />
      <div
        className={cn(
          "flex shrink-0 items-center gap-1",
          !compact && "@max-[14rem]:min-w-0 @max-[14rem]:shrink @max-[14rem]:flex-wrap",
        )}
      >
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void add()}
          disabled={busy || !title.trim()}
        >
          {say("Add")}
        </Button>
        <Button
          variant="tertiary"
          size="xs"
          onClick={() => onMore(defaults())}
          title={say("Add with links, a plan and more")}
        >
          {say("More…")}
        </Button>
      </div>
    </div>
  );
}
