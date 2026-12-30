// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { inOutlook, isEditableProvider, isOutlook, sayFor } from "./serviceWords";

describe("a sentence about an Outlook event", () => {
  it("names Outlook where the calendar's own names Google", () => {
    expect(inOutlook("Saved to Google Calendar.")).toBe("Saved to Outlook.");
    expect(inOutlook("Google didn't answer.")).toBe("Outlook didn't answer.");
    expect(inOutlook("Turn it on in Settings › Connectors › Google Calendar.")).toBe(
      "Turn it on in Settings › Connectors › Outlook Calendar.",
    );
    expect(inOutlook("Google needs you to sign in again.")).toBe(
      "Microsoft needs you to sign in again.",
    );
  });

  it("never touches the user's own words", () => {
    expect(inOutlook("“Google interview” was saved to Google Calendar.")).toBe(
      "“Google interview” was saved to Outlook.",
    );
  });

  it("is chosen by whose event it is", () => {
    const line = "Saved to Google Calendar.";
    expect(sayFor("outlook:me@example.com:AAMk")(line)).toBe("Saved to Outlook.");
    expect(sayFor("gcal:me@example.com:abc")(line)).toBe(line);
    expect(sayFor(null)(line)).toBe(line);
    // An address that only mentions Outlook is no Outlook account.
    expect(isOutlook("gcal:outlook:x@example.com")).toBe(false);
  });
});

it("PM can change Google's and Outlook's calendars, and no feed", () => {
  expect(
    ["google", "microsoft", "icloud", "other", null, undefined].map(isEditableProvider),
  ).toEqual([true, true, false, false, false, false]);
});
