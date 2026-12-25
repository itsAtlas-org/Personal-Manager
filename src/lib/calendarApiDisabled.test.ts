// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import { calendarApiDisabled } from "./calendarApiDisabled";

const LINK =
  "https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=123";

it("reads PM's sentence, and the words an older version stored", () => {
  // As `GoogleRefusal::sentence` writes it.
  const now = `The Google API this needs isn't turned on in your Google Cloud project (Google error 403). Turn it on, wait a few minutes, then try again: ${LINK}`;
  const before = `Google Calendar API has not been used in project 123 before or it is disabled. Enable it by visiting ${LINK} then retry.`;
  for (const error of [now, before]) {
    expect(calendarApiDisabled(error)).toEqual({ enableUrl: LINK });
  }
});

it("offers the console's own page when the message has no link", () => {
  expect(
    calendarApiDisabled("The Google API this needs isn't turned on in your project")?.enableUrl,
  ).toContain("https://console.cloud.google.com/");
});

it("leaves every other error alone", () => {
  expect(calendarApiDisabled(null)).toBeNull();
  expect(calendarApiDisabled("Google didn't allow this. (Google error 403)")).toBeNull();
});
