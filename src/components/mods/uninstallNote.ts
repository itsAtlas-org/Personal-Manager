// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Mods tab says once an uninstall has finished, when the mod's row is no longer there to say
// it. Plain words; the mod's name is its own text, and so is a deletion problem's sentence (the
// backend's).

import type { MapLeft, ModUninstalled } from "../../lib/modsTypes";
import { LIST_UNREAD } from "../mapData/areaWords";
import { quoteName } from "./modText";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

/** What had to stay of the map, each area's file by its path: it isn't encrypted, and once the mod is gone
 *  nothing else tells the person of it. Streaming is off by then, whatever became of the files. */
export function mapLeftWords({ kept, areas, strangers, listUnread }: MapLeft): string {
  const parts = [];
  if (kept || areas.length > 0) {
    parts.push(
      say(
        "PM stopped streaming the map, but couldn't delete all it kept of it. Settings, under Storage, has the rest.",
      ),
    );
  }
  if (areas.length > 0) {
    parts.push(
      say("PM couldn't reach or delete these map area files, which aren't encrypted: {join}.", {
        join: sayCommas(areas),
      }),
    );
  }
  if (strangers.length > 0) {
    parts.push(
      say(
        "PM left what isn't the file it made: {join}. A map area isn't encrypted, so if you moved yours, delete it yourself.",
        { join: sayCommas(strangers) },
      ),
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
  const parts = [say("{name} was uninstalled.", { name: quoteName(name) })];
  if (kept) parts.push(kept);
  if (!done.filesRemoved) {
    parts.push(say("PM couldn't delete all of its files, and will clear them out itself later."));
  }
  const g = done.giftsDeleted;
  if (g) {
    const gone = [
      g.tasks > 0 ? sayCount(g.tasks, "{n} task", "{n} tasks") : null,
      g.milestones > 0 ? sayCount(g.milestones, "{n} milestone", "{n} milestones") : null,
      g.documents > 0 ? sayCount(g.documents, "{n} note", "{n} notes") : null,
    ].filter((x): x is string => x !== null);
    if (gone.length > 0)
      parts.push(say("Deleted what it made: {join}.", { join: sayCommas(gone) }));
    if (g.problem)
      parts.push(say("PM couldn't delete everything it made: {problem}", { problem: g.problem }));
  }
  if (done.mapLeft) parts.push(mapLeftWords(done.mapLeft));
  return {
    warning: !done.filesRemoved || Boolean(g?.problem) || done.mapLeft !== null,
    text: parts.join(" "),
  };
}
