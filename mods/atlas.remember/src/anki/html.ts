// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words and the pictures of what Anki keeps as a page of its own: fields and templates are HTML there. PM's own
// reader goes over its characters, never the browser's (INVARIANTS.md I-23), so nothing in it runs or loads, and only
// text comes out.

import { BLOCKS, tokens } from "../../../../src/kit/lib/htmlTokens";

/** What plays something, or shows something of its own: what stands inside is for a browser that can't. */
const UNSEEN = new Set(["object", "audio", "video"]);
/** Anki's sign for a sound, and for a voice that reads something aloud. */
const SOUND = /\[sound:[^\]]*\]|\[anki:[^\]]*\][\s\S]*?\[\/anki:[^\]]*\]|\[anki:[^\]]*\]/g;

export interface Plain {
  text: string;
  /** The names of its pictures. */
  pictures: string[];
  hasSound: boolean;
}

const named = (source: string): string => {
  try {
    return decodeURIComponent(source);
  } catch {
    return source;
  }
};

/** Most fields have no mark in them at all. */
const MARKED = /[<&]/;

const lines = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();

export function plainOf(html: string): Plain {
  const heard = html.replace(SOUND, " ");
  const hasSound = heard !== html;
  if (!MARKED.test(heard)) return { text: lines(heard), pictures: [], hasSound };
  const pictures: string[] = [];
  let text = "";
  let unseen = 0;
  let isFirstInRow = true;
  for (const token of tokens(heard)) {
    if (token.kind === "start" || token.kind === "end") {
      const { name } = token;
      const isStart = token.kind === "start";
      if (UNSEEN.has(name)) unseen = Math.max(0, unseen + (isStart ? 1 : -1));
      if (unseen > 0) continue;
      if (name === "img" && isStart) {
        const source = token.attrs.find((one) => one.name === "src")?.value ?? "";
        if (source !== "" && !/^(?:https?|data):/i.test(source)) pictures.push(named(source));
      } else if (name === "br" || BLOCKS.has(name)) text += "\n";
      if (!isStart) continue;
      if (name === "li") text += "• ";
      if (name === "tr") isFirstInRow = true;
      if (name === "td" || name === "th") {
        if (!isFirstInRow) text += " ";
        isFirstInRow = false;
      }
    } else if ((token.kind === "text" || token.kind === "literal") && unseen === 0) {
      // A line break in the source is a space on a page.
      text += token.text.replace(/\s+/g, " ");
    }
  }
  return { text: lines(text), pictures: [...new Set(pictures)], hasSound };
}
