// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where a link goes, in the two parts a person reads it by: whose page it is, and the rest. The first part
// is what tells a real link from a false one, so nothing may hide its end: that is where the owner's name
// stands ("bank.example.evil.example" is evil.example's). A name too long to show loses its start.

export interface LinkAddress {
  /** Whose page: the host, with "http://" before it where the way there isn't encrypted. */
  host: string;
  /** What comes after it, shortened at its end. Empty for a front page. */
  rest: string;
}

const HOST_MAX = 72;
const REST_MAX = 90;

const keepEnd = (text: string, max: number) =>
  text.length > max ? `…${text.slice(1 - max)}` : text;
const keepStart = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** `url` as it is shown, or null for what is no web address. As the browser reads it: letters of another
 *  script that look like ours come out as "xn--…", and a name put before an "@" to mislead is left out. */
export function linkAddress(url: string): LinkAddress | null {
  let to: URL;
  try {
    to = new URL(url);
  } catch {
    return null;
  }
  if (to.protocol !== "https:" && to.protocol !== "http:") return null;
  const rest = to.pathname + to.search + to.hash;
  return {
    host: (to.protocol === "http:" ? "http://" : "") + keepEnd(to.host, HOST_MAX),
    rest: rest === "/" ? "" : keepStart(rest, REST_MAX),
  };
}

/** A mail address as it is shown: the end, whose mail it is, always stays. */
export const shownMailAddress = (address: string) => keepEnd(address, HOST_MAX);
