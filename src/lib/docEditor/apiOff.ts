// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { calendarApiDisabled } from "../calendarApiDisabled";

/** Which of Google's APIs a console link turns on. */
const NAMES: [host: string, name: string][] = [
  ["docs.googleapis.com", "Google Docs API"],
  ["drive.googleapis.com", "Google Drive API"],
];

/** The words and the page for "that API is off in your Google project", which a Google Doc needs one more
 *  of than the rest of Drive does. Null for any other message, and for one with no page to go to. */
export function apiOff(message: string): { words: string; url: string } | null {
  const url = calendarApiDisabled(message)?.enableUrl;
  if (!url || !message.includes(url)) return null;
  const name = NAMES.find(([host]) => url.includes(host))?.[1] ?? "Google API this needs";
  return {
    words: `The ${name} isn’t turned on in your Google project yet. Turn it on, wait a few minutes, then try again.`,
    url,
  };
}
