// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Words as PM keeps them (`tidy_user_line` in src-tauri/src/mods/package.rs): PM refuses a line on Focus that it would
// have to tidy, and one refused line refuses them all.

// Zero-width, direction and filler characters, and tags, without the emoji joiner (U+200D) and the
// variation selectors (U+FE00 to U+FE0F), which a line may keep.
const HIDDEN =
  /\u00AD|\u034F|\u061C|\u115F|\u1160|\u17B4|\u17B5|[\u180B-\u180F]|\u200B|\u200C|[\u200E\u200F]|[\u2028-\u202E]|[\u2060-\u206F]|\u3164|\uFEFF|\uFFA0|[\uFFF0-\uFFFB]|[\u{E0000}-\u{E0FFF}]|\p{Cc}/gu;

function tidy(text: string): string {
  const kept = text.replace(/\s/g, " ").replace(HIDDEN, "").trim();
  if (/^(?:\u200D|[\uFE00-\uFE0F])*$/u.test(kept)) return "";
  return kept.replace(/(\p{M}{4})\p{M}+/gu, "$1");
}

/** One tidy line of at most `most` characters, counted as Rust counts them. */
export const tidyLine = (text: string, most: number): string =>
  // Tidied again, because the cut may land after a space or inside an emoji.
  tidy(Array.from(tidy(text)).slice(0, most).join(""));

/** The same for words of several lines. Lines with nothing on them go. */
export const tidyText = (text: string, most: number): string =>
  Array.from(
    text
      .split(/\r\n|[\r\n\u2028\u2029]/)
      .map(tidy)
      .filter((line) => line !== "")
      .join("\n"),
  )
    .slice(0, most)
    .join("")
    .trim();

/** Cut at a word, with three dots for what is missing. */
export function clip(text: string, most: number): string {
  const all = Array.from(text);
  if (all.length <= most) return text;
  const cut = all.slice(0, most - 1).join("");
  const word = cut.search(/\s\S*$/);
  return `${word > most / 2 ? cut.slice(0, word) : cut}…`;
}
