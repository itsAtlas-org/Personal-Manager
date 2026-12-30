// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The task lists and milestones Focus draws: Today's tasks (`FocusToday`) and Upcoming.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dayKey, parseLocal, startOfDay } from "./calendar-layout";
import {
  listAllMilestones,
  listArchivedProjects,
  listTasks,
  listTaskStacks,
  onTasksChanged,
} from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";
import type { Milestone, Task, TaskStack } from "./types";
import { useNowTick } from "./useNowTick";

/** CalendarView's task inputs. */
export interface TodayData {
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
export function useTodayTasks(): {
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
