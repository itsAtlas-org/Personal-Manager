// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Cards from a table of words: what Anki, Quizlet and most others write as text, one card on a line, with a tab, a
// semicolon or a comma between its sides. Anki puts lines before it that say how it is written.
// https://docs.ankiweb.net/importing/text-files.html

import { cells } from "../../../../src/kit/lib/csv";
import { clip, tidyText } from "../recall/line";
import { pointOf, type Draft } from "../recall/store";
import { BACK_MOST, FRONT_MOST, HOOK_MOST, TITLE_MOST } from "../recall/stored";
import { gapsOf } from "./cards";
import type { Found, FoundCard } from "./found";
import { plainOf } from "./html";

const SEPARATORS: Record<string, string> = {
  tab: "\t",
  comma: ",",
  semicolon: ";",
  pipe: "|",
  space: " ",
  colon: ":",
};
const GUESSES = ["\t", ";", ",", "|"];

/** The file's words, or null when it has none, like a picture. Excel writes UTF-16 or the signs of old Windows too. */
export function wordsOf(bytes: Uint8Array<ArrayBuffer>): string | null {
  const [first, second] = bytes;
  const as = (encoding: string, fatal = false) =>
    new TextDecoder(encoding, { fatal }).decode(bytes);
  let text: string;
  if (first === 0xff && second === 0xfe) text = as("utf-16le");
  else if (first === 0xfe && second === 0xff) text = as("utf-16be");
  else {
    try {
      text = as("utf-8", true);
    } catch {
      text = as("windows-1252");
    }
  }
  return text.includes("\0") ? null : text;
}

/** The one that stands in most of the first lines. */
function guessed(text: string): string {
  const lines = text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(0, 50);
  const count = (sign: string) => lines.filter((line) => line.includes(sign)).length;
  return GUESSES.reduce((best, sign) => (count(sign) > count(best) ? sign : best));
}

export function foundInTable(text: string, name: string): Found {
  const all = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const said = new Map<string, string>();
  let rest = all;
  while (rest.startsWith("#")) {
    const end = rest.indexOf("\n");
    const line = end < 0 ? rest : rest.slice(0, end);
    // The first card's own name can begin with the same sign.
    const between = SEPARATORS[said.get("separator")?.trim().toLowerCase() ?? ""];
    if (between !== undefined && line.includes(between)) break;
    rest = end < 0 ? "" : rest.slice(end + 1);
    const [, key, value] = /^#([a-z ]+):(.*)$/i.exec(line) ?? [];
    if (key !== undefined) said.set(key.trim().toLowerCase(), value);
  }
  const wanted = said.get("separator")?.trim() ?? "";
  const separator =
    SEPARATORS[wanted.toLowerCase()] ?? (wanted.length === 1 ? wanted : guessed(rest));
  // Without a word about it, signs of HTML are taken for what they look like.
  const isHtml = said.has("html")
    ? said.get("html")?.trim() === "true"
    : /<(?:br|div|b|i|img|p|span)\b[^>]*>|&(?:nbsp|amp|lt|gt|quot);/i.test(rest);
  // The one kind of Anki's own that makes two cards of a line.
  const isBoth = (kind = ""): boolean => /\(and reversed card\)/.test(kind);
  const columnOf = (key: string): number => Number(said.get(`${key} column`) ?? 0) - 1;
  const deckAt = columnOf("deck");
  const aside = new Set([deckAt, ...["notetype", "tags", "guid"].map(columnOf)]);

  const title = clip((said.get("deck") ?? name).split("::").join(": ").trim() || name, TITLE_MOST);
  const sets = new Map<string, FoundCard[]>();
  const left = { onlySound: 0, empty: 0, noPicture: 0, noSound: 0 };
  for (const row of cells(rest, separator)) {
    const sides = row
      .filter((_, at) => !aside.has(at))
      .map((cell) => (isHtml ? plainOf(cell) : { text: cell, pictures: [], hasSound: false }));
    const draft = cardOf(
      sides.map((side) => tidyText(side.text, BACK_MOST)),
      isBoth(row[columnOf("notetype")] ?? said.get("notetype")),
    );
    if (draft === null) {
      left[sides.some(({ hasSound }) => hasSound) ? "onlySound" : "empty"] += 1;
      continue;
    }
    if (sides.some(({ pictures }) => pictures.length > 0)) left.noPicture += 1;
    if (sides.some(({ hasSound }) => hasSound)) left.noSound += 1;
    const deck = row[deckAt] === undefined || row[deckAt] === "" ? null : row[deckAt];
    const into = deck === null ? title : clip(deck.split("::").join(": "), TITLE_MOST);
    const these = sets.get(into) ?? [];
    sets.set(into, these);
    these.push({ draft, stopped: false, asks: {} });
  }
  return {
    sets: Array.from(sets, ([title, cards]) => ({ title, cards })),
    pictures: new Map(),
    morePictures: 0,
    ...left,
  };
}

/** A sentence with gaps, or a question with its answer. What stands in more columns helps it stick. */
function cardOf([front = "", back = "", ...more]: readonly string[], both: boolean): Draft | null {
  const hookOf = (texts: readonly string[]) =>
    clip(texts.filter((text) => text !== "").join("\n"), HOOK_MOST);
  // The parts of a picture, without the picture.
  if (front.includes("image-occlusion:")) return null;
  const gaps = /\{\{c\d/.test(front) ? gapsOf(front) : null;
  if (gaps !== null)
    return { kind: "gap", text: gaps, hook: hookOf([back, ...more]), picture: null };
  if (front === "" || back === "") return null;
  return pointOf({
    front: clip(front, FRONT_MOST),
    back: clip(back, BACK_MOST),
    hook: hookOf(more),
    both,
  });
}
