// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The table of text's Runway (PA-2): the same columns, lanes and cards as `RunwayBoard`, drawn as
// mono text blocks, never a pixel board. Each column is a `── Today ──` rule with its days beside
// it, then `fg` and `bg` sub-heads over `[ ]` / `[~]` / `[x]` rows, each deadline in its tone.
// The accent is on today alone. Any column's rule folds it. Under each rule from today on,
// the column's events, read-only. There's no pointer drag here (the rule here: nothing is
// dragged in this layout); a task moves, and moves up or down its lane, from its Move… menu, the same
// one the board's cards have.

import { useState } from "react";
import {
  cardCount,
  linkedEvent,
  milestoneDone,
  type RunwayCard,
  type RunwayColumn,
  type RunwayTaskCard,
  type TaskPlan,
} from "../../../lib/runway";
import { milestoneName } from "../../../lib/milestoneName";
import {
  deadlineInfo,
  nextStatus,
  STACK_KIND_LABEL,
  TASK_STATUS_LABEL,
  TONE_CLASS,
} from "../../../lib/tasks";
import type { CalendarEvent, Task, TaskLane, TaskStatus } from "../../../lib/types";
import { drawnTitle } from "../../../lib/ownEvents";
import { useDepth } from "../../../theme";
import { DeadlineChip, MadeByChip } from "../../../kit/tasks/TaskBits";
import { TaskEditor } from "../../tasks/TaskEditor";
import { Button, Callout, cn } from "../../ui";
import {
  eventWhen,
  linkedDue,
  memberPlace,
  rolledWords,
  useRunwayActions,
  useRunwayFolds,
  type RunwayProps,
} from "../views/runwayLogic";
import {
  milestoneCardItems,
  onCardMenu,
  stackCardItems,
  taskCardItems,
  type RunwayMenuCtx,
} from "../views/runwayMenu";
import { DeleteTaskAsk, EventsStrip, MoveMenu } from "../views/runwayParts";
import { say } from "../../../kit/lib/words";

/** The task open in the editor from a row's edit. A new task is CalendarView's (the top bar's + New
 *  task). */
type Editing = { task: Task } | null;

interface RowCtx extends RunwayMenuCtx {
  today: Date;
  columns: RunwayColumn[];
  events: CalendarEvent[];
  cycle: (task: Task, next: Task["status"]) => void;
  replan: (tasks: readonly Task[], planFor: (t: Task) => TaskPlan | null, where: string) => void;
  reorder: (order: number[], said: string) => void;
  edit: (task: Task) => void;
  askDelete: (task: Task) => void;
  onOpenProject?: (project: string) => void;
  onEventClick?: (ev: CalendarEvent, anchor: DOMRect) => void;
}

const LANES: { lane: TaskLane; label: string }[] = [
  { lane: "foreground", label: say("fg") },
  { lane: "background", label: say("bg") },
];

export function TerminalRunway(props: RunwayProps) {
  const { events, now, colorOf, onEditWindow, onOpenProject, onEventClick, onShowList, announce } =
    props;
  const { today, columns, model, strips } = props.runway;
  const { error, cycle, replan, reorder, remove } = useRunwayActions(announce);
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<Task | null>(null);
  // Any column folds, as on the board, and each fold is remembered (one key for both systems).
  const { isFolded, toggle } = useRunwayFolds();
  const isOpenCol = (c: RunwayColumn) => !isFolded(c);

  const ctx: RowCtx = {
    today,
    columns,
    events,
    cycle,
    replan: (ts, planFor, where) => replan(ts, planFor, where),
    reorder,
    edit: (task) => setEditing({ task }),
    askDelete: setDeleting,
    onOpenProject,
    onEventClick,
  };

  return (
    <div data-help="calendar-runway" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {error && (
        <div className="px-4 pt-2">
          <Callout as="p">{error}</Callout>
        </div>
      )}
      <div className="flex flex-col gap-3 px-4 py-2 font-mono text-xs">
        {columns.map((c) => {
          const lanes = model.lanes[c.id] ?? { foreground: [], background: [] };
          const open = isOpenCol(c);
          const count = cardCount(lanes);
          const { windowId } = c;
          return (
            <section key={c.id} aria-label={c.label}>
              <div className="flex items-baseline gap-2">
                <button
                  type="button"
                  aria-expanded={open}
                  title={open ? say("Fold this column") : say("Show this column")}
                  onClick={() => toggle(c)}
                  className={cn(
                    "hover:text-ink",
                    c.today ? "text-accent-text" : c.kind === "past" ? "text-ink3" : "text-ink2",
                  )}
                >
                  ── {c.label} ({count}) {open ? "▾" : "▸"} ──
                </button>
                <span className={c.today ? "text-accent-text" : "text-ink4"}>{c.sub}</span>
                {windowId && (
                  <Button
                    variant="tertiary"
                    size="xs"
                    className="font-mono"
                    aria-label={say("Edit the window {label}", { label: c.label })}
                    onClick={() => onEditWindow(windowId)}
                  >
                    {say("edit")}
                  </Button>
                )}
              </div>
              {open && (
                <EventsStrip
                  strip={strips[c.id]}
                  column={c}
                  now={now}
                  colorOf={colorOf}
                  onEventClick={onEventClick}
                  onShowList={onShowList}
                  terminal
                />
              )}
              {open &&
                LANES.map(({ lane, label }) => (
                  <div key={lane} className="pl-2">
                    <p className="text-ink4">{label}</p>
                    {lanes[lane].length === 0 ? (
                      <p className="pl-3 text-ink4">{say("empty")}</p>
                    ) : (
                      <ul className="flex flex-col">
                        {lanes[lane].map((card) => (
                          <Row
                            key={rowKey(card)}
                            card={card}
                            column={c}
                            laneCards={lanes[lane]}
                            ctx={ctx}
                          />
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
            </section>
          );
        })}
        <section aria-label={say("Parked")}>
          <p className="text-ink2">{say("── Parked ──")}</p>
          {model.parked.length === 0 ? (
            <p className="pl-3 text-ink4">{say("nothing parked")}</p>
          ) : (
            <ul className="flex flex-col pl-2">
              {model.parked.map((card) => (
                <TaskRow
                  key={card.task.id}
                  card={card}
                  column={null}
                  laneCards={model.parked}
                  ctx={ctx}
                />
              ))}
            </ul>
          )}
        </section>
      </div>
      <TaskEditor
        open={editing !== null}
        task={editing ? editing.task : null}
        onClose={() => setEditing(null)}
      />
      <DeleteTaskAsk task={deleting} remove={remove} onClose={() => setDeleting(null)} />
    </div>
  );
}

function rowKey(card: RunwayCard): string {
  if (card.kind === "task") return `task:${card.task.id}`;
  if (card.kind === "milestone") return `milestone:${card.milestone.id}`;
  return `stack:${card.stack.id}`;
}

function Row({
  card,
  column,
  laneCards,
  ctx,
}: {
  card: RunwayCard;
  column: RunwayColumn | null;
  laneCards: readonly RunwayCard[];
  ctx: RowCtx;
}) {
  if (card.kind === "task")
    return <TaskRow card={card} column={column} laneCards={laneCards} ctx={ctx} />;
  if (card.kind === "milestone") {
    const m = card.milestone;
    const met = milestoneDone(m);
    // Its deadline in its tone wherever it sits (plain once met), as a task's is.
    const info = m.due_date ? deadlineInfo(m.due_date.slice(0, 10), "hard", ctx.today, met) : null;
    return (
      <li
        className="flex items-baseline gap-2 pl-3"
        onContextMenu={onCardMenu(say("Milestone {label}", { label: milestoneName(m.label) }), () =>
          milestoneCardItems(m, ctx),
        )}
      >
        <button
          type="button"
          onClick={() => ctx.onOpenProject?.(m.project_name)}
          title={say("Open {projectName}", { projectName: m.project_name })}
          className={cn("min-w-0 text-left text-ink2 hover:text-ink", met && "line-through")}
        >
          ◆ {milestoneName(m.label)} · {m.project_name}
        </button>
        <MadeByChip made={m.madeBy} />
        {info && <span className={TONE_CLASS[info.tone]}>{info.text}</span>}
      </li>
    );
  }
  return <StackRow card={card} column={column} laneCards={laneCards} ctx={ctx} />;
}

function StackRow({
  card,
  column,
  laneCards,
  ctx,
}: {
  card: Extract<RunwayCard, { kind: "stack" }>;
  column: RunwayColumn | null;
  laneCards: readonly RunwayCard[];
  ctx: RowCtx;
}) {
  const { showMeta } = useDepth();
  const [open, setOpen] = useState(false);
  const title = card.stack.title || STACK_KIND_LABEL[card.stack.kind];
  return (
    <li
      className="flex flex-col pl-3"
      onContextMenu={onCardMenu(say("Stack {title}", { title }), () =>
        stackCardItems(card.tasks, column, laneCards, ctx, open, setOpen),
      )}
    >
      <div className="flex items-baseline gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="min-w-0 text-left text-ink2 hover:text-ink"
        >
          {say("≡ {title} ({left} left) {x}", { title, left: card.left, x: open ? "▾" : "▸" })}
        </button>
        {card.next && showMeta && (
          <span className="text-ink3">{say("next: {title}", { title: card.next.title })}</span>
        )}
        <MoveMenu
          name={say("the stack {title}", { title })}
          tasks={card.tasks}
          columns={ctx.columns}
          here={column?.id ?? null}
          onReplan={(planFor, where) => ctx.replan(card.tasks, planFor, where)}
          laneCards={laneCards}
          onReorder={ctx.reorder}
          terminal
        />
      </div>
      {open && (
        <div className="flex flex-col pl-3">
          {card.stack.note && <p className="whitespace-pre-wrap text-ink3">{card.stack.note}</p>}
          {/* The whole stack, each task saying where it is planned. */}
          <ul className="flex flex-col" aria-label={say("The stack {title}", { title })}>
            {card.chain.map((m) => (
              <TaskRow
                key={m.card.task.id}
                card={m.card}
                column={
                  m.columnId === null
                    ? null
                    : (ctx.columns.find((c) => c.id === m.columnId) ?? null)
                }
                place={memberPlace(ctx.columns, m.columnId)}
                ctx={ctx}
              />
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

const TEXT_TICK: Record<TaskStatus, string> = { todo: "[ ]", doing: "[~]", done: "[x]" };

/** A task's status as text, in a table of text. Named as the board's box is, so it reads the same. */
function TextTick({
  status,
  onCycle,
}: {
  status: TaskStatus;
  onCycle: (next: TaskStatus) => void;
}) {
  const next = nextStatus(status);
  const name = say("{status}: mark as {next}", {
    status: TASK_STATUS_LABEL[status],
    next: TASK_STATUS_LABEL[next].toLowerCase(),
  });
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      onClick={() => onCycle(next)}
      className="inline-flex min-h-[var(--tap-min,24px)] min-w-[var(--tap-min,24px)] shrink-0 items-center justify-center whitespace-pre font-mono text-ink2 hover:text-ink"
    >
      {TEXT_TICK[status]}
    </button>
  );
}

function TaskRow({
  card,
  column,
  laneCards,
  place,
  ctx,
}: {
  card: RunwayTaskCard;
  column: RunwayColumn | null;
  /** Its lane's rows, as drawn: its Move… menu's up and down. */
  laneCards?: readonly RunwayCard[];
  /** In an opened stack: where it is planned. */
  place?: string;
  ctx: RowCtx;
}) {
  const { showMeta } = useDepth();
  const [whyOpen, setWhyOpen] = useState(false);
  const t = card.task;
  const ev = linkedEvent(
    ctx.events,
    t.event_uid,
    ctx.today,
    t.deadline_from === "event" ? t.effective_deadline : null,
  );
  const due = linkedDue(t);
  const rolled = rolledWords(card);
  const titleCls = cn(
    "min-w-0 text-left",
    t.status === "done" ? "text-ink3 line-through" : "text-ink",
  );
  return (
    <li
      className="flex flex-col"
      onContextMenu={onCardMenu(say("Task {title}", { title: t.title }), (anchor) =>
        taskCardItems(t, column, laneCards, ctx, anchor),
      )}
    >
      <div className="flex flex-wrap items-baseline gap-x-2">
        <TextTick status={t.status} onCycle={(next) => ctx.cycle(t, next)} />
        {t.why && showMeta ? (
          <button
            type="button"
            aria-expanded={whyOpen}
            title={whyOpen ? say("Hide the note") : say("Show why")}
            onClick={() => setWhyOpen(!whyOpen)}
            className={cn(titleCls, "hover:text-accent-text")}
          >
            {t.title}
          </button>
        ) : (
          <span className={titleCls}>{t.title}</span>
        )}
        {place !== undefined && <span className="text-ink3">{place}</span>}
        <DeadlineChip task={t} today={ctx.today} />
        {rolled && <span className="text-st-look">{rolled}</span>}
        <MadeByChip made={t.madeBy} />
        {t.project_name && (
          <button
            type="button"
            className="text-ink3 hover:text-ink"
            title={say("Open {projectName}", { projectName: t.project_name })}
            onClick={() => ctx.onOpenProject?.(t.project_name!)}
          >
            {t.project_name}
          </button>
        )}
        {ev && (
          <button
            type="button"
            className="text-ink3 hover:text-ink"
            title={drawnTitle(ev)}
            aria-label={say("Open the event {ev}", { ev: drawnTitle(ev) })}
            onClick={(e) => ctx.onEventClick?.(ev, e.currentTarget.getBoundingClientRect())}
          >
            @ {eventWhen(ev)}
          </button>
        )}
        <Button
          variant="tertiary"
          size="xs"
          className="font-mono"
          onClick={() => ctx.edit(t)}
          aria-label={say("Edit {title}", { title: t.title })}
          title={say("Edit task")}
        >
          {say("edit")}
        </Button>
        <MoveMenu
          name={t.title}
          tasks={[t]}
          columns={ctx.columns}
          here={t.parked ? null : (column?.id ?? null)}
          onReplan={(planFor, where) => ctx.replan([t], planFor, where)}
          laneCards={laneCards}
          onReorder={ctx.reorder}
          terminal
        />
      </div>
      {whyOpen && t.why && <p className="whitespace-pre-wrap pl-8 text-ink3">{t.why}</p>}
      {due && showMeta && <p className="pl-8 text-ink4">{due}</p>}
    </li>
  );
}
