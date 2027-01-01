// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The new entries of watched documents, filed in projects like the Archivist files documents (#1513): what
// waits under To review in Documents, and what a project's page has. The project is suggested and kept by PM
// (`assistant/entry_filing.rs`); here it is read, and read again when it changes.

import { useEffect, useRef, useState } from "react";
import { entriesInProject, entriesWaiting, onWatchChanged } from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";
import type { EntriesInProject, EntriesWaiting, WatchSorting, WorkLogPart } from "./types";
import { say, sayAs } from "../kit/lib/words";

/** What PM can do with new entries, in the words of a choice. */
export const SORTINGS: { value: WatchSorting; label: string; detail: string }[] = [
  {
    value: "ask",
    label: say("Suggest a project and ask me"),
    detail: say(
      "Each new entry waits in Documents, under To review, with a suggestion until you say yes.",
    ),
  },
  {
    value: "itself",
    label: say("File them by itself"),
    detail: say(
      "Only an entry that fits no project waits under To review in Documents. You can move the others later.",
    ),
  },
  {
    value: "off",
    label: say("Don't file them"),
    detail: say("PM only tells you what is new."),
  },
];

/** The headings of the work log, in the order they matter for a day. */
export const WORK_PARTS: { part: WorkLogPart; label: string }[] = [
  { part: "waiting", label: say("Waiting on you") },
  { part: "working", label: say("Working now") },
  { part: "other", label: say("Other lines") },
  { part: "quiet", label: sayAs("nothing going on", "Quiet") },
  { part: "finished", label: say("Finished") },
  { part: "notes", label: say("Notes") },
];

/** The site a link goes to, for its name. */
export function siteOf(link: string): string {
  try {
    return new URL(link).host;
  } catch {
    return link;
  }
}

/** `read`, now and whenever what is watched or filed changes. Null until the first answer; the newest read
 *  wins, and a failed one keeps the last. */
function useRead<T>(read: () => Promise<T>, key: string): T | null {
  const [found, setFound] = useState<{ key: string; now: T } | null>(null);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let latest = 0;
    const again = () => {
      const asked = ++latest;
      reader
        .current()
        .then((now) => {
          if (asked === latest) setFound({ key, now });
        })
        .catch(() => {});
    };
    again();
    const off = subscribeUntilCleanup(() => onWatchChanged(again));
    return () => {
      latest = -1;
      off();
    };
  }, [key]);
  return found?.key === key ? found.now : null;
}

/** What waits to be reviewed, or null when nothing does. */
export function useEntriesWaiting(): EntriesWaiting | null {
  const now = useRead(entriesWaiting, "");
  return now?.entries?.length || now?.names?.length ? now : null;
}

/** What was filed in `project` and what the work logs say about it, or null when that is nothing. */
export function useEntriesInProject(project: string): EntriesInProject | null {
  const now = useRead(() => entriesInProject(project), project);
  return now?.entries?.length || now?.work?.length ? now : null;
}
