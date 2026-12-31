// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { inEnglish } from "./said";

const CALENDAR_API_ENABLE_URL =
  "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com";

/**
 * Recognise "the Calendar API isn't on in your Google Cloud project" and pull the project's own enable
 * link out of the message. PM's sentence (`GoogleRefusal::sentence` in google_refusal.rs) says "isn't
 * turned on"; the other two are Google's words, which older versions kept as an account's last error.
 * Returns `null` for any other error, which is shown as it is.
 */
export function calendarApiDisabled(error: string | null): { enableUrl: string } | null {
  if (!error) return null;
  if (
    !/Google API this needs isn.t turned on|has not been used in project|accessNotConfigured/i.test(
      inEnglish(error),
    )
  ) {
    return null;
  }
  const url = error.match(/https?:\/\/[^\s"'<>]+/)?.[0]?.replace(/[.,;:]+$/, "");
  return { enableUrl: url ?? CALENDAR_API_ENABLE_URL };
}
