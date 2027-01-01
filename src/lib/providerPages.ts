// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The providers' own pages that a sign-in's one-time setup sends people to, for the two places that walk
// through it: Settings → Connectors, and setup.

export const GOOGLE_PAGES = {
  project: "https://console.cloud.google.com/projectcreate",
  /** Makes a Personal project with its desktop client: only the account that makes it can sign in. */
  personal: "https://console.cloud.google.com/auth/overview/personal?clientType=desktop",
  audience: "https://console.cloud.google.com/auth/audience",
  clients: "https://console.cloud.google.com/auth/clients",
  calendarApi: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com",
  peopleApi: "https://console.cloud.google.com/apis/library/people.googleapis.com",
  gmailApi: "https://console.cloud.google.com/apis/library/gmail.googleapis.com",
  driveApi: "https://console.cloud.google.com/apis/library/drive.googleapis.com",
  docsApi: "https://console.cloud.google.com/apis/library/docs.googleapis.com",
  sheetsApi: "https://console.cloud.google.com/apis/library/sheets.googleapis.com",
  /** Asked for by itself: health is no part of "Link everything at once". */
  healthApi: "https://console.cloud.google.com/apis/library/health.googleapis.com",
  /** The six before it in one go. */
  allApis:
    "https://console.cloud.google.com/flows/enableapi?apiid=calendar-json.googleapis.com,people.googleapis.com,gmail.googleapis.com,drive.googleapis.com,docs.googleapis.com,sheets.googleapis.com",
  /** What searching Google live takes: each service, and Google's MCP server for it. */
  liveApis:
    "https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com,drivemcp.googleapis.com,gmail.googleapis.com,gmailmcp.googleapis.com,calendar-json.googleapis.com,calendarmcp.googleapis.com",
} as const;

/** Where somebody asks for the files a service has of them. Whoop has none: that is in its app. */
export const EXPORT_PAGES = {
  strava: "https://www.strava.com/account",
  takeout: "https://takeout.google.com/",
} as const;

/** Where somebody makes a connection for PM at Notion, and where they take it away again. */
export const NOTION_CONNECTIONS_URL = "https://www.notion.so/profile/integrations";

export const MICROSOFT_REGISTER_URL =
  "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade";
/** Where a personal account gets the directory Microsoft asks for before it lets anyone register an app. */
export const AZURE_FREE_URL = "https://azure.microsoft.com/free";

/** Where a person takes back what they let an app do. PM can't: Microsoft has no call for it. */
export const MICROSOFT_APPS = {
  personal: "https://account.live.com/consent/Manage",
  work: "https://myapps.microsoft.com",
} as const;

/** Where an Apple ID's app-specific passwords are made. */
export const APPLE_ACCOUNT_URL = "https://account.apple.com";

/** Where a personal Microsoft account removes an app it allowed (an app can't remove itself). */
export const MICROSOFT_APPS_URL = "https://account.live.com/consent/Manage";
