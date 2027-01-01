// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A line of the person's words as PM keeps it (`tidy_user_line` in src-tauri/src/mods/package.rs): PM
// refuses a Calendar entry whose label it would have to tidy, and one refused entry refuses them all.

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

/** Several lines, each tidied, without empty ones at the ends and never two of them together. */
export function tidyLines(text: string, most: number): string {
  const lines = Array.from(text)
    .slice(0, most)
    .join("")
    .split(/\r\n?|[\n\u2028\u2029]/u)
    .map((line) => tidy(line));
  return lines
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .replace(/^\n+|\n+$/gu, "");
}
