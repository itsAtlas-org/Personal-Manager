// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The written briefing taken apart for the page: one sentence with what matters most, then groups of short
// lines. PM stores it as Markdown with a heading for each group (`laid_out` in src-tauri/src/briefing.rs), and
// the headings are PM's own keys, so they are said here in the language PM is in. A briefing from before, or
// from a model that named no group, has none and is all lead.

import { say } from "../kit/lib/words";

export const BRIEFING_GROUPS = {
  first: say("Do first"),
  today: say("Also today"),
  soon: say("Coming up"),
  waiting: say("Waiting or gone quiet"),
} as const;

export type BriefingGroup = keyof typeof BRIEFING_GROUPS;

export interface BriefingText {
  lead: string;
  groups: { key: BriefingGroup; lines: string[] }[];
}

/** How many lines show while it is kept short. */
const LINES_SHORT = 3;

export function briefingText(text: string): BriefingText {
  const lead: string[] = [];
  const groups: BriefingText["groups"] = [];
  for (const line of text.split("\n")) {
    const heading = /^### (\w+)$/.exec(line)?.[1];
    if (heading && Object.keys(BRIEFING_GROUPS).includes(heading)) {
      groups.push({ key: heading as BriefingGroup, lines: [] });
    } else if (groups.length === 0) {
      lead.push(line);
    } else if (line.trim()) {
      groups[groups.length - 1].lines.push(line.replace(/^- /, ""));
    }
  }
  return { lead: lead.join("\n").trim(), groups: groups.filter((g) => g.lines.length > 0) };
}

/** The first few lines of it, whole ones. The same object comes back when that is all there is. */
export function shortBriefing(whole: BriefingText): BriefingText {
  let room = LINES_SHORT;
  const groups = whole.groups.flatMap((g) => {
    const lines = g.lines.slice(0, room);
    room -= lines.length;
    return lines.length > 0 ? [{ ...g, lines }] : [];
  });
  const cut = whole.groups.reduce((n, g) => n + g.lines.length, 0) > LINES_SHORT;
  return cut ? { ...whole, groups } : whole;
}
