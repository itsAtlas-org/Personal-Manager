// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The lists whose rows PM follows as milestones (#1706), for the places one is begun, shown or ended: a
// document's right-click menu, Review, and a project's page.

import { useEffect, useRef, useState } from "react";
import type { MenuItem } from "../kit/lib/contextMenu";
import { say } from "../kit/lib/words";
import { onTasksChanged, onTrackedChanged, trackedIn, trackedOffers } from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";
import type { Document, TrackedList, TrackedRow } from "./types";

/** What the dialog is about: a spreadsheet, and the project its rows go to unless the person says another. */
export interface TrackAsk {
  document: number;
  name: string;
  project: string | null;
  /** The tab to open on. */
  part?: string;
}

/** Whether PM could track this document's rows: a spreadsheet that it reads where it lives. */
export function isSheet(doc: Document): boolean {
  return (
    doc.source_type === "index_only" &&
    doc.source_state === "ok" &&
    (!!doc.external_ref?.startsWith("https://docs.google.com/spreadsheets/") ||
      /\.(xlsx|xlsm|csv)$/i.test(doc.title))
  );
}

/** The menu item of a document, or none where there are no rows to track. */
export function trackItem(doc: Document, ask: (what: TrackAsk) => void): MenuItem | null {
  if (!isSheet(doc)) return null;
  const project = doc.project.trim();
  return {
    label: say("Track its rows…"),
    onSelect: () =>
      ask({
        document: doc.id,
        name: doc.title,
        project: project && project !== "Unsorted" ? project : null,
      }),
  };
}

/** `read`, now and whenever a list changes, and after any change to a milestone. The newest read wins, and a
 *  failed one keeps the last. */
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
    const offs = [
      subscribeUntilCleanup(() => onTrackedChanged(again)),
      subscribeUntilCleanup(() => onTasksChanged(again)),
    ];
    return () => {
      latest = -1;
      for (const off of offs) off();
    };
  }, [key]);
  return found?.key === key ? found.now : null;
}

/** The lists with milestones in `project`. */
export function useTrackedIn(project: string): TrackedList[] {
  return useRead(() => trackedIn(project), project) ?? NONE;
}
const NONE: TrackedList[] = [];

/** What the lists say of the milestones they made, by milestone. */
export function rowsByMilestone(lists: readonly TrackedList[]): ReadonlyMap<number, TrackedRow> {
  return new Map(lists.flatMap((l) => l.rows).map((row) => [row.milestone, row]));
}

/** The documents among `docs` whose columns look like a list to track, and that isn't tracked yet. */
export function useTrackOffers(docs: readonly Document[]): ReadonlySet<number> {
  const ids = docs.filter(isSheet).map((d) => d.id);
  const found = useRead(
    async () => new Set(ids.length > 0 ? await trackedOffers(ids) : []),
    ids.join(),
  );
  return found ?? NO_OFFERS;
}
const NO_OFFERS: ReadonlySet<number> = new Set();
