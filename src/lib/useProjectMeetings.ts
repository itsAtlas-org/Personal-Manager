// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A project page's meetings as data (#1333). The page holds them, not their panel, since whether
// there's anything to show decides how its side panel is laid out, and the details of one opened
// from the list outlive the panel when its last row goes.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectMeeting, ProjectMeetings } from "./types";
import {
  onCalendarSynced,
  onCalendarWriteLanded,
  onEventProjectsChanged,
  projectMeetings,
} from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";

/** The meeting whose details are open: the row as it was clicked, the button it was clicked on, and
 *  the ids of the rows that followed it then, nearest first. */
export interface OpenMeeting {
  meeting: ProjectMeeting;
  anchor: DOMRect;
  from: HTMLElement;
  after: string[];
}

/** `project`'s meetings, read again when a link changes anywhere, and when a calendar sync or one of
 *  PM's own saves or deletes writes events. `data` is null until the first read; a failed read keeps the last. */
export function useProjectMeetings(project: string) {
  const [read, setRead] = useState<{ project: string; data: ProjectMeetings } | null>(null);
  const [open, setOpen] = useState<OpenMeeting | null>(null);
  // The newest read wins: an older one arriving late, or another project's, changes nothing.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const asked = ++latest.current;
    try {
      const data = await projectMeetings(project);
      if (asked === latest.current) setRead({ project, data });
      return data;
    } catch {
      return null;
    }
  }, [project]);

  useEffect(() => {
    setOpen(null);
    void refresh();
    const again = () => void refresh();
    const offChanged = subscribeUntilCleanup(() => onEventProjectsChanged(again));
    const offSynced = subscribeUntilCleanup(() => onCalendarSynced(again));
    const offLanded = subscribeUntilCleanup(() => onCalendarWriteLanded(again));
    return () => {
      offChanged();
      offSynced();
      offLanded();
    };
  }, [refresh]);

  const data = read?.project === project ? read.data : null;
  return {
    data,
    any: !!data && (data.upcoming.length > 0 || data.suggested.length > 0),
    refresh,
    open,
    setOpen,
  };
}
