// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type Ref } from "react";
import type { Milestone, MilestoneStatus, TrackedRow } from "../lib/types";
import { milestoneName, storedMilestoneName } from "../lib/milestoneName";
import { openContextMenu, wantsAppMenu } from "../lib/contextMenu";
import { milestoneMenuItems } from "../lib/milestoneMenu";
import { madeByText } from "../kit/lib/madeBy";
import { MILESTONE_STATUSES, milestoneStatus } from "../kit/lib/milestoneStatus";
import { MadeByChip } from "../kit/tasks/TaskBits";
import {
  addMilestone,
  deleteMilestone,
  quietMilestoneInProgress,
  reorderMilestones,
  setMilestoneEvent,
  setMilestoneStatus,
  updateMilestone,
} from "../lib/ipc";
import { formatDateOnly } from "../lib/format";
import { runMutation } from "../lib/runMutation";
import { DateField } from "./DateField";
import { Button, Callout, ConfirmDialog, Input, Select } from "./ui";
import { say, sayCount, sayWith } from "../kit/lib/words";

interface Props {
  project: string;
  /** The project's milestones, in the order the parent wants them shown (controlled). */
  milestones: Milestone[];
  /** Called after any mutation so the parent refetches and reflects the new state. */
  onChanged: () => void;
  /** Read-only summary (no edit controls) — for lower depth / display surfaces. */
  readOnly?: boolean;
  /** Manual reorder mode: show the per-row ↑/↓ arrows. False under an active sort, where reordering
   *  would persist a wrong `sort_order` (onMove swaps by array index). Defaults to true so callers
   *  that don't sort (e.g. FocusView's project-edit form) keep the arrows. */
  manualOrder?: boolean;
  /** What a tracked list says of its milestones, by milestone (#1706). */
  tracked?: ReadonlyMap<number, TrackedRow>;
  /** How many completed milestones the parent's "Completed" checkbox is hiding right now. When the
   *  list is empty only because of that, say so rather than "No milestones yet". */
  hiddenCompleted?: number;
}

/** A project's milestones (multi-deadline, card 7): add / edit / remove / reorder, and mark
 *  met. An existing calendar-linked milestone still shows its synced date read-only and can be
 *  unlinked, but new links are no longer created here. The focus view's single status is derived
 *  from the nearest unmet one. Controlled by the parent: each mutation persists then calls
 *  `onChanged` to refetch. */
export function MilestoneList({
  project,
  milestones,
  onChanged,
  readOnly = false,
  manualOrder = true,
  tracked,
  hiddenCompleted = 0,
}: Props) {
  // A single error line for the whole list: any row's failed mutation surfaces here instead
  // of silently no-opping (F3-8). Declared before the read-only early return to keep the hook
  // order stable.
  const [error, setError] = useState<string | null>(null);
  // Scroll the first not-yet-completed milestone to the top of the panel once per project, so the
  // list opens on what's next with any completed ones tucked above (scroll up to see them) — only
  // when there are completed rows before it. Hooks run before the read-only early return to keep the
  // hook order stable; there the ref simply isn't attached, so the effect no-ops.
  const firstUnmetIdx = milestones.findIndex((m) => m.state !== "met");
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const scrolledForRef = useRef<string | null>(null);
  useEffect(() => {
    if (milestones.length === 0 || scrolledForRef.current === project) return;
    scrolledForRef.current = project;
    if (firstUnmetIdx > 0) anchorRef.current?.scrollIntoView({ block: "start" });
  }, [project, milestones, firstUnmetIdx]);
  if (readOnly) {
    return <MilestoneSummary milestones={milestones} />;
  }

  return (
    <div className="flex flex-col gap-1.5" data-help="project-milestones">
      {milestones.length === 0 && (
        <p
          role={hiddenCompleted > 0 ? "status" : undefined}
          className="rounded-[var(--radius-sm)] border border-dashed border-border px-3 py-2 text-xs text-ink3"
        >
          {hiddenCompleted > 0
            ? sayCount(
                hiddenCompleted,
                "1 completed milestone is hidden. Tick Completed to show it.",
                "{n} completed milestones are hidden. Tick Completed to show them.",
              )
            : say("No milestones yet. Add a deadline below.")}
        </p>
      )}
      {milestones.map((m, i) => (
        <MilestoneRow
          key={m.id}
          m={m}
          row={tracked?.get(m.id)}
          isFirst={i === 0}
          isLast={i === milestones.length - 1}
          anchorRef={i === firstUnmetIdx ? anchorRef : undefined}
          onChanged={onChanged}
          onError={setError}
          onMove={
            manualOrder
              ? (dir) => {
                  const j = i + dir;
                  if (j < 0 || j >= milestones.length) return;
                  const ids = milestones.map((x) => x.id);
                  [ids[i], ids[j]] = [ids[j], ids[i]];
                  void runMutation(async () => {
                    await reorderMilestones(project, ids);
                    onChanged();
                  }, setError);
                }
              : undefined
          }
        />
      ))}
      <AddMilestone project={project} onChanged={onChanged} onError={setError} />
      {error && <MilestoneError message={error} />}
    </div>
  );
}

/** A calm inline error line for a milestone mutation that the backend rejected. */
function MilestoneError({ message }: { message: string }) {
  return <Callout as="p">{message}</Callout>;
}

/** A calm read-only line per milestone — used at lower depth where editing is hidden. */
function MilestoneSummary({ milestones }: { milestones: Milestone[] }) {
  if (milestones.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 font-num text-xs text-ink3">
      {milestones.map((m) => {
        // Only the in-between values add anything here: "not started" is the default and "done" is
        // already carried by the strike-through, so naming either would just be noise.
        const status = milestoneStatus(m);
        const progress =
          m.in_progress_days != null
            ? say("In progress for {inProgressDays} days", { inProgressDays: m.in_progress_days })
            : status === "in_progress" || status === "almost_done"
              ? MILESTONE_STATUSES.find((s) => s.value === status)?.label
              : null;
        return (
          <li key={m.id} className={m.state === "met" ? "line-through opacity-60" : ""}>
            {m.madeBy ? (
              say("{label}{x}{x2}{x3} · made by {madeBy}", {
                label: milestoneName(m.label),
                x: m.due_date ? ` · ${formatDateOnly(m.due_date.slice(0, 10))}` : "",
                x2: progress ? ` · ${progress}` : "",
                x3: m.calendar_linked ? " 📅" : "",
                madeBy: madeByText(m.madeBy),
              })
            ) : (
              <>
                {milestoneName(m.label)}
                {m.due_date ? ` · ${formatDateOnly(m.due_date.slice(0, 10))}` : ""}
                {progress ? ` · ${progress}` : ""}
                {m.calendar_linked ? " 📅" : ""}
                {""}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function MilestoneRow({
  m,
  row,
  isFirst,
  isLast,
  anchorRef,
  onChanged,
  onError,
  onMove,
}: {
  m: Milestone;
  /** The row of a tracked list it stands for. */
  row?: TrackedRow;
  isFirst: boolean;
  isLast: boolean;
  /** Attached to the first not-yet-completed row so the list can scroll it into view on open. */
  anchorRef?: Ref<HTMLDivElement>;
  onChanged: () => void;
  onError: (message: string | null) => void;
  /** Reorder within the list. Omitted (undefined) hides the ↑/↓ arrows — see `manualOrder`. */
  onMove?: (dir: -1 | 1) => void;
}) {
  const [label, setLabel] = useState(milestoneName(m.label));
  const [date, setDate] = useState(m.due_date?.slice(0, 10) ?? "");
  const met = m.state === "met";
  const status = milestoneStatus(m);
  // The question being asked about this row, from its own button or its menu: both open the same
  // dialog, so neither removes nor unlinks on a bare click. Neither can be undone from here.
  const [asking, setAsking] = useState<"remove" | "unlink" | null>(null);
  const [busy, setBusy] = useState(false);
  // The row's own element, kept beside the list's optional scroll anchor so focus can return into it.
  const rowRef = useRef<HTMLDivElement | null>(null);
  const setRow = (el: HTMLDivElement | null) => {
    rowRef.current = el;
    if (typeof anchorRef === "function") anchorRef(el);
    else if (anchorRef) anchorRef.current = el;
  };

  async function confirmAsk() {
    const which = asking;
    if (!which) return;
    setBusy(true);
    await runMutation(async () => {
      if (which === "remove") await deleteMilestone(m.id);
      else await setMilestoneEvent(m.id, null, m.due_date?.slice(0, 10) ?? null);
      onChanged();
    }, onError);
    setBusy(false);
    setAsking(null);
    // The Unlink button that opened this question is gone once the row is unlinked, so the dialog's
    // focus restore would land on <body>: put focus on the row's progress control instead. (A removed
    // row is gone altogether; its list keeps the focus restore's fallback.) Deferred so it runs after
    // the dialog has closed and restored its own.
    if (which === "unlink") {
      setTimeout(
        () =>
          rowRef.current?.querySelector<HTMLElement>('[aria-label="Milestone progress"]')?.focus(),
        0,
      );
    }
  }

  const chooseStatus = (next: MilestoneStatus) =>
    void runMutation(async () => {
      await setMilestoneStatus(m.id, next);
      onChanged();
    }, onError);

  // The line goes with the refetch, and its button with it: focus goes to the row's progress, as it does
  // after an unlink.
  const notNow = () =>
    void runMutation(async () => {
      await quietMilestoneInProgress(m.id);
      onChanged();
      rowRef.current?.querySelector<HTMLElement>('[aria-label="Milestone progress"]')?.focus();
    }, onError);

  // The row's menu: from a right-click on its padding or gaps, or the Menu key / Shift+F10 on one of
  // its buttons (the row isn't focusable). The label, date and progress controls keep the system
  // menu, as every text field does.
  const onMenu = (e: ReactMouseEvent) => {
    if (!wantsAppMenu(e)) return;
    openContextMenu(
      e,
      say("Milestone {label}", { label: milestoneName(m.label) }),
      milestoneMenuItems(m, status, {
        setStatus: chooseStatus,
        onMove,
        isFirst,
        isLast,
        askUnlink: () => setAsking("unlink"),
        askRemove: () => setAsking("remove"),
      }),
      { withFallback: true },
    );
  };

  // Adopt fresh values when a refetch brings them in (e.g. a calendar-linked date syncing). Rows are
  // keyed by id, so the instance survives a refetch and would otherwise keep its MOUNT-time values
  // for ever — and `persist`'s no-op guard compares those locals against the LIVE prop, so a stale
  // local is exactly the case that fails to short-circuit and writes the outdated day back.
  useEffect(() => setLabel(milestoneName(m.label)), [m.label]);
  useEffect(() => setDate(m.due_date?.slice(0, 10) ?? ""), [m.due_date]);

  // Persist label (+ PM-native date) on blur, skipping a no-op so we don't refetch needlessly.
  // `dateOverride` is how DateField commits: it hands us the new value directly, because reading
  // `date` here right after a `setDate` in the same tick would see the PREVIOUS render's value and
  // silently persist the old day. Reports whether the write landed, so an optimistic caller can put
  // its field back; a no-op counts as success, or a legitimate nothing-to-do would read as a refusal.
  // The date is sent only when it was changed here: it may have been moved since this page read it.
  async function persist(dateOverride?: string): Promise<boolean> {
    const nextLabel = storedMilestoneName(label);
    const effectiveDate = dateOverride ?? date;
    const nextDate = m.calendar_linked ? null : effectiveDate || null;
    const curDate = m.calendar_linked ? null : (m.due_date?.slice(0, 10) ?? null);
    if (nextLabel === m.label && nextDate === curDate) return true;
    return await runMutation(async () => {
      await updateMilestone(m.id, nextLabel, nextDate === curDate ? undefined : nextDate);
      onChanged();
    }, onError);
  }

  // Two explicit lines so the row never has to side-scroll, however narrow the panel: line 1 is
  // the label + remove ×; line 2 is the date (or the synced calendar date) plus the progress
  // dropdown and the ↑/↓ reorder arrows — so line 1 leaves the label its full width. Every text
  // field is `min-w-0 flex-1` so it shrinks rather than forcing horizontal overflow.
  //
  // The two lines share one left edge. Line 2 used to be indented `pl-6` to clear the done tick-box
  // that led line 1; with the tick-box gone that indent hung the date field off nothing, which read
  // as a gap in the card rather than as alignment.
  //
  // There is deliberately no done tick-box beside the dropdown. It and the dropdown's "Done" were
  // two controls writing the same fact, which meant two things to keep in step and two places to
  // look to learn one answer. The dropdown is the single writer; `set_milestone_status` carries
  // `state` along with it (and reopens the flag when a milestone moves OFF done, exactly as
  // un-ticking used to), so nothing downstream can tell the difference.
  //
  // In a panel too narrow for that (large text in a small window) the name takes the whole line, the
  // × goes below it and the progress is as wide as the card. The row is measured by a wrapper of its
  // own, which holds the row alone: a container may trap a `fixed` dialog, and the confirm is one.
  //
  // The confirm is a SIBLING of the row div, not a child. A child would inherit a met row's
  // `opacity-70` and its stacking context (a faded dialog that later rows can paint over), and a
  // right-click on the dialog would bubble to the row's menu handler and pop the row menu over an
  // aria-modal prompt.
  return (
    <>
      <div className="@container">
        <div
          ref={setRow}
          onContextMenu={onMenu}
          className={`rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 py-1.5 @max-[11rem]:px-1 ${
            met ? "opacity-70" : ""
          }`}
        >
          <div className="flex items-center gap-2 @max-[11rem]:flex-wrap @max-[11rem]:justify-end @max-[11rem]:gap-1">
            <Input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onBlur={() => void persist()}
              placeholder={say("label")}
              // A name longer than the field reads whole on hover.
              title={label}
              className={`h-7 min-w-0 flex-1 text-xs @max-[11rem]:basis-full @max-[11rem]:px-1.5 ${met ? "line-through" : ""}`}
            />
            <Button
              variant="tertiary"
              size="xs"
              onClick={() => setAsking("remove")}
              title={say("Remove milestone")}
              aria-label={say("Remove milestone {label}", { label: milestoneName(m.label) })}
              className="shrink-0 hover:text-st-blocked"
            >
              ×
            </Button>
          </div>

          {m.madeBy && (
            <div className="mt-1 flex">
              <MadeByChip made={m.madeBy} />
            </div>
          )}

          <div className="mt-1 flex flex-wrap items-center gap-2">
            {m.calendar_linked ? (
              <span
                className={`flex min-w-0 flex-1 items-center gap-1 text-xs text-accent-text ${
                  met ? "line-through" : ""
                }`}
                title={
                  m.event_missing
                    ? say("Linked event not found in your synced calendars")
                    : say("Synced from calendar")
                }
              >
                <span className="truncate">
                  📅 {m.due_date ? formatDateOnly(m.due_date.slice(0, 10)) : "—"}
                </span>
                {m.event_missing && <span className="shrink-0 text-st-due">⚠</span>}
                <Button
                  variant="tertiary"
                  size="xs"
                  onClick={() => setAsking("unlink")}
                  title={say(
                    "Unlink from calendar — the date becomes editable, but it can't be re-linked",
                  )}
                  className="shrink-0"
                >
                  {say("Unlink")}
                </Button>
              </span>
            ) : (
              <DateField
                value={date}
                onCommit={(iso) => {
                  const prev = date;
                  setDate(iso);
                  // A refused write is followed by no refetch, so `m` never changes and the adopt effect
                  // above cannot undo this — put the field back rather than leave it showing, and later
                  // silently re-committing, a date the backend rejected.
                  void persist(iso).then((ok) => {
                    if (!ok) setDate(prev);
                  });
                }}
                ariaLabel={say("Milestone deadline")}
                // The basis is room for a whole DD-MM-YYYY (in rem, so it follows the text size):
                // where it and the progress don't both fit, the progress wraps below.
                wrapperClassName="min-w-0 flex-1 basis-24"
                className={`h-7 px-1.5 text-xs ${met ? "line-through" : ""}`}
              />
            )}
            <Select
              compact
              value={status}
              aria-label={say("Milestone progress")}
              title={say("How far along this milestone is")}
              onChange={(e) => chooseStatus(e.target.value as MilestoneStatus)}
              className="max-w-full shrink-0 @max-[11rem]:w-full @max-[11rem]:px-1"
            >
              {MILESTONE_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
            {onMove && (
              <div className="flex shrink-0 items-center">
                <Button
                  variant="tertiary"
                  size="xs"
                  onClick={() => onMove(-1)}
                  disabled={isFirst}
                  title={say("Move up")}
                >
                  ↑
                </Button>
                <Button
                  variant="tertiary"
                  size="xs"
                  onClick={() => onMove(1)}
                  disabled={isLast}
                  title={say("Move down")}
                >
                  ↓
                </Button>
              </div>
            )}
          </div>

          {row && <ListSays row={row} />}

          {m.in_progress_days != null && (
            <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 text-xs text-ink3">
              <span>
                {sayWith("In progress for <span>{inProgressDays}</span> days", {
                  span: (c) => <span className="font-num">{c}</span>,
                  inProgressDays: m.in_progress_days,
                })}
              </span>
              <Button
                variant="tertiary"
                size="xs"
                onClick={notNow}
                title={say("Say no more about it for a week, or until its progress changes")}
                aria-label={say("Not now: {label} has been in progress for {inProgressDays} days", {
                  label: milestoneName(m.label),
                  inProgressDays: m.in_progress_days,
                })}
                className="shrink-0"
              >
                {say("Not now")}
              </Button>
            </div>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={asking !== null}
        title={
          asking === "unlink" ? say("Unlink from the calendar?") : say("Remove this milestone?")
        }
        confirmLabel={asking === "unlink" ? say("Unlink") : say("Remove")}
        danger
        busy={busy}
        onConfirm={() => void confirmAsk()}
        onClose={() => (busy ? undefined : setAsking(null))}
      >
        {asking === "unlink"
          ? say(
              "“{label}” keeps its date, which becomes editable, but it can’t be linked to the calendar event again.",
              { label: milestoneName(m.label) },
            )
          : say(
              "“{label}” goes from the project and the calendar. Tasks linked to it stay, without the link.",
              { label: milestoneName(m.label) },
            )}
        {asking === "remove" && row && (
          <span className="mt-2 block">
            {say("Its row stays in the list, and PM doesn't track that row any more.")}
          </span>
        )}
      </ConfirmDialog>
    </>
  );
}

/** Where a tracked list says something else than the milestone does. Nothing to do about it: the list's
 *  next change to it counts again. */
function ListSays({ row }: { row: TrackedRow }) {
  const status = MILESTONE_STATUSES.find((s) => s.value === row.status)?.label;
  const due = row.due && formatDateOnly(row.due);
  const says = [status, due].filter(Boolean).join(", ");
  if (!row.gone && !says) return null;
  return (
    <p className="mt-1 text-xs text-ink3">
      {row.gone ? say("Not in the list any more") : say("In the list: {says}", { says })}
    </p>
  );
}

/** The "add a milestone" row at the foot of the list. */
function AddMilestone({
  project,
  onChanged,
  onError,
}: {
  project: string;
  onChanged: () => void;
  onError: (message: string | null) => void;
}) {
  const [label, setLabel] = useState("");
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    if (!label.trim() && !date) return;
    setBusy(true);
    const ok = await runMutation(
      () => addMilestone(project, storedMilestoneName(label), date || null, null),
      onError,
    );
    if (ok) {
      setLabel("");
      setDate("");
      onChanged();
    }
    setBusy(false);
  }

  // flex-wrap + min-w-0 basis: the name and date share the row when there's room and the
  // date drops to its own line when the panel is narrow — never a fixed width that overflows.
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && void add()}
        placeholder={say("New milestone (e.g. pitch)")}
        className="h-7 min-w-0 flex-1 basis-28 text-xs"
      />
      <DateField
        value={date}
        onCommit={setDate}
        ariaLabel={say("New milestone deadline")}
        wrapperClassName="min-w-0 flex-1 basis-28"
        className="h-7 px-1.5 text-xs"
      />
      <Button
        variant="secondary"
        size="sm"
        onClick={add}
        disabled={busy || (!label.trim() && !date)}
        className="shrink-0"
      >
        {say("Add")}
      </Button>
    </div>
  );
}
