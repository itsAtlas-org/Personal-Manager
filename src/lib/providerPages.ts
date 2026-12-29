// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The providers' own pages that a sign-in's one-time setup sends people to, for the two places that walk
// through it: Settings → Connectors, and setup.

export const GOOGLE_PAGES = {
  project: "https://console.cloud.google.com/projectcreate",
  audience: "https://console.cloud.google.com/auth/audience",
  clients: "https://console.cloud.google.com/auth/clients",
  calendarApi: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com",
  peopleApi: "https://console.cloud.google.com/apis/library/people.googleapis.com",
  driveApi: "https://console.cloud.google.com/apis/library/drive.googleapis.com",
  sheetsApi: "https://console.cloud.google.com/apis/library/sheets.googleapis.com",
} as const;

export const MICROSOFT_REGISTER_URL =
  "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade";

/** Where an Apple ID's app-specific passwords are made. */
export const APPLE_ACCOUNT_URL = "https://account.apple.com";

/** Where a personal Microsoft account removes an app it allowed (an app can't remove itself). */
export const MICROSOFT_APPS_URL = "https://account.live.com/consent/Manage";
