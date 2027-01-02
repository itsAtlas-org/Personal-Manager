// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The address that hands a page to PM: `atlas-pm:save?url=…&title=…&text=…`. PM reads it in
// `src-tauri/src/open_anywhere/handed.rs`.

/** Windows and Chrome drop an address for another program that is longer than 2,048 letters. */
const LONGEST = 2000;
const LONGEST_TITLE = 300;

/** What a page calls itself, without what isn't its title: "(3) How to graft - YouTube". */
export function titleOf(title, url) {
  const host = URL.canParse(url) ? new URL(url).hostname : "";
  const youtube = host === "youtube.com" || host.endsWith(".youtube.com");
  const own = youtube ? title.replace(/^\(\d+\+?\)\s*/, "").replace(/ - YouTube$/, "") : title;
  return own.replace(/\s+/g, " ").trim();
}

/** The longest start of `text` that still fits when it is written into an address. */
function fitting(text, room) {
  let out = "";
  let used = 0;
  // Letter by letter, so that none is cut in two.
  for (const letter of text.toWellFormed()) {
    used += encodeURIComponent(letter).length;
    if (used > room) break;
    out += letter;
  }
  return out;
}

/** The address, or null for what isn't a page on the web (the browser's own pages, a file). */
export function addressFor({ url, title = "", text = "" }) {
  if (!/^https?:\/\//i.test(url ?? "")) return null;
  let address = `atlas-pm:save?url=${encodeURIComponent(url)}`;
  if (address.length > LONGEST) return null;
  const add = (name, words, most) => {
    const start = `&${name}=`;
    const room = Math.min(most, LONGEST - address.length - start.length);
    const kept = fitting(words.trim(), room);
    if (kept !== "") address += start + encodeURIComponent(kept);
  };
  add("title", titleOf(title, url), LONGEST_TITLE);
  add("text", text, LONGEST);
  return address;
}
