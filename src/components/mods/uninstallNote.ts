// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Mods tab says once an uninstall has finished, when the mod's row is no longer there to say
// it. Plain words; the mod's name is its own text, and so is a deletion problem's sentence (the
// backend's).

import type { MapLeft, ModUninstalled } from "../../lib/modsTypes";
import { LIST_UNREAD } from "../mapData/areaWords";
import { quoteName } from "./modText";

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What had to stay of the map, each area's file by its path: it isn't encrypted, and once the mod is gone
 *  nothing else tells the person of it. Streaming is off by then, whatever became of the files. */
export function mapLeftWords({ kept, areas, strangers, listUnread }: MapLeft): string {
  const parts = [];
  if (kept || areas.length > 0) {
    parts.push(
      "PM stopped streaming the map, but couldn't delete all it kept of it. Settings, under Storage, has the rest.",
    );
  }
  if (areas.length > 0) {
    parts.push(
      `PM couldn't reach or delete these map area files, which aren't encrypted: ${areas.join(", ")}.`,
    );
  }
  if (strangers.length > 0) {
    parts.push(
      `PM left what isn't the file it made: ${strangers.join(", ")}. A map area isn't encrypted, so if you moved yours, delete it yourself.`,
    );
  }
  if (listUnread) parts.push(LIST_UNREAD);
  return parts.join(" ");
}

export function uninstallNote(
  name: string,
  done: ModUninstalled,
  /** What PM kept first (the Pinboard's notes), already a sentence. */
  kept: string | null = null,
): { warning: boolean; text: string } {
  const parts = [`${quoteName(name)} was uninstalled.`];
  if (kept) parts.push(kept);
  if (!done.filesRemoved) {
    parts.push("PM couldn't delete all of its files, and will clear them out itself later.");
  }
  const g = done.giftsDeleted;
  if (g) {
    const gone = [
      g.tasks > 0 ? plural(g.tasks, "task", "tasks") : null,
      g.milestones > 0 ? plural(g.milestones, "milestone", "milestones") : null,
      g.documents > 0 ? plural(g.documents, "note", "notes") : null,
    ].filter((x): x is string => x !== null);
    if (gone.length > 0) parts.push(`Deleted what it made: ${gone.join(", ")}.`);
    if (g.problem) parts.push(`PM couldn't delete everything it made: ${g.problem}`);
  }
  if (done.mapLeft) parts.push(mapLeftWords(done.mapLeft));
  return {
    warning: !done.filesRemoved || Boolean(g?.problem) || done.mapLeft !== null,
    text: parts.join(" "),
  };
}
