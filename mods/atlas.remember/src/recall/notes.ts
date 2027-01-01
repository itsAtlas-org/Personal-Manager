// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Notes into points, without a model: a heading with what stands under it, "term: meaning", or a line of its own.
// Everything it finds is only offered; the person ticks what they want.

import { clip, tidyLine, tidyText } from "./line";
import { BACK_MOST, FRONT_MOST } from "./stored";

export interface PointDraft {
  front: string;
  back: string;
}

const HEADING = /^\s{0,3}#{1,6}\s+(.+?)\s*#*$/;
const BULLET = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+/;
const RULE = /^\s*(?:[-*_]\s*){3,}$/;
/** What stands between a word and its meaning. A colon within a time or an address isn't one. */
const BETWEEN = /\t+|\s+[=\u2013\u2014-]\s+|:\s+/;
/** The longest word that has a meaning after it: a longer one is a sentence. */
const TERM_MOST = 90;
export const DRAFTS_MOST = 100;

/** Markdown's marks are no part of the words. */
const unmarked = (text: string): string =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
    .replace(/(^|\s)[*_](\S(?:.*?\S)?)[*_](?=\s|$|[.,;:!?])/g, "$1$2");

const draft = (front: string, back: string): PointDraft => ({
  front: tidyLine(clip(unmarked(front), FRONT_MOST), FRONT_MOST),
  back: tidyText(clip(unmarked(back), BACK_MOST), BACK_MOST),
});

function lineDraft(line: string): PointDraft {
  const text = line.replace(BULLET, "");
  const between = BETWEEN.exec(text);
  if (between === null || between.index === 0 || between.index > TERM_MOST) return draft(text, "");
  return draft(text.slice(0, between.index), text.slice(between.index + between[0].length));
}

/** What can be learnt from these notes. */
export function pointsIn(notes: string): PointDraft[] {
  const lines = notes.split(/\r?\n/).filter((line) => !RULE.test(line));
  const headings = lines.filter((line) => HEADING.test(line)).length;
  const drafts: PointDraft[] = [];
  if (headings >= 2) {
    let front = "";
    let under: string[] = [];
    const end = () => {
      if (front !== "") drafts.push(draft(front, under.join("\n")));
      under = [];
    };
    for (const line of lines) {
      const heading = HEADING.exec(line)?.[1];
      if (heading === undefined) under.push(line.replace(BULLET, "").trim());
      else {
        end();
        front = heading;
      }
    }
    end();
  } else {
    drafts.push(...lines.filter((line) => !HEADING.test(line)).map(lineDraft));
  }
  const had = new Set<string>();
  return drafts
    .filter(({ front }) => {
      if (front === "" || had.has(front)) return false;
      had.add(front);
      return true;
    })
    .slice(0, DRAFTS_MOST);
}
