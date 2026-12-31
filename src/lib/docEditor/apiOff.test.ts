// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";

import { apiOff } from "./apiOff";

// `GoogleRefusal::sentence` (google_refusal.rs) with the link Google gives.
const said = (api: string) =>
  `The Google API this needs isn't turned on in your Google Cloud project (Google error 403). Turn it on, wait a few minutes, then try again: https://console.developers.google.com/apis/api/${api}.googleapis.com/overview?project=123`;

it("names the API that is off, and has the way to its page", () => {
  const off = apiOff(said("docs"))!;
  expect(off.words).toMatch(/^The Google Docs API isn’t turned on/);
  expect(off.words).not.toContain("http");
  expect(off.url).toBe(
    "https://console.developers.google.com/apis/api/docs.googleapis.com/overview?project=123",
  );
  expect(apiOff(said("drive"))!.words).toMatch(/Google Drive API/);
});

it("leaves every other message as it is", () => {
  expect(apiOff("This document has changed since you opened it.")).toBeNull();
  expect(apiOff("The Google API this needs isn't turned on in your project.")).toBeNull();
});
