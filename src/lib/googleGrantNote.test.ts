// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, it, expect } from "vitest";
import { googleGrantNote } from "./googleGrantNote";
import type { GoogleUse } from "./types";

const note = (service: "calendar" | "drive" | "contacts", keptFor: GoogleUse[]) =>
  googleGrantNote({ service, email: "me@example.com", keptFor });

describe("googleGrantNote", () => {
  it("says nothing when the disconnect revoked PM's access", () => {
    expect(note("calendar", [])).toBeNull();
  });

  it("names the account, the service that left, and the one that kept the access", () => {
    expect(note("calendar", ["drive"])).toBe(
      "Disconnected me@example.com from Google Calendar. PM still uses this account for Google Drive, so Google keeps PM's access to it. To remove PM's access completely, disconnect that too, or remove PM at",
    );
    expect(note("drive", ["calendar"])).toContain(
      "Disconnected me@example.com from Google Drive. PM still uses this account for Google Calendar,",
    );
  });

  // Turning backups off never revokes (#600), so the note must not promise that it removes access.
  it("never tells you that turning off backups removes PM's access", () => {
    const onlyBackup = note("drive", ["backup"]);
    expect(onlyBackup).toBe(
      "Disconnected me@example.com from Google Drive. PM still uses this account for backups, so Google keeps PM's access to it. Turning off backups keeps that access too, so PM can still tidy the backups it already made. To remove it completely, remove PM at",
    );
    expect(onlyBackup).not.toContain("disconnect that too");
    expect(note("calendar", ["drive", "backup"])).toContain(
      "for Google Drive and backups, so Google keeps PM's access to it. Turning off backups keeps that access too, so PM can still tidy the backups it already made. To remove it completely, disconnect Google Drive and remove PM at",
    );
  });

  // Google keeps the whole grant, so after a Calendar disconnect of an account with editing granted,
  // the access it keeps can still change that calendar's events.
  it("says when the access Google keeps includes changing calendar events", () => {
    const out = googleGrantNote({
      service: "calendar",
      email: "me@example.com",
      keptFor: ["drive"],
      calendarWrite: true,
    });
    expect(out).toContain(
      "so Google keeps PM's access to it, including the permission to change its calendar events you gave when you turned on editing. To remove",
    );
    // Only a Calendar disconnect carries it; a Drive disconnect's note is unchanged.
    expect(
      googleGrantNote({
        service: "drive",
        email: "me@example.com",
        keptFor: ["calendar"],
        calendarWrite: true,
      }),
    ).not.toContain("change its calendar events");
  });

  it("joins three features into one list", () => {
    expect(note("drive", ["calendar", "drive", "backup"])).toContain(
      "for Google Calendar, Google Drive and backups, so",
    );
  });

  // A Calendar disconnect must not revoke Contacts' access and the reverse, so each says so.
  it("names Google Contacts, whether it left or stayed", () => {
    expect(note("calendar", ["contacts"])).toBe(
      "Disconnected me@example.com from Google Calendar. PM still uses this account for Google Contacts, so Google keeps PM's access to it. To remove PM's access completely, disconnect that too, or remove PM at",
    );
    expect(note("contacts", ["calendar"])).toBe(
      "Disconnected me@example.com from Google Contacts. PM still uses this account for Google Calendar, so Google keeps PM's access to it. To remove PM's access completely, disconnect that too, or remove PM at",
    );
    expect(note("contacts", [])).toBeNull();
    expect(note("drive", ["calendar", "contacts", "backup"])).toContain(
      "for Google Calendar, Google Contacts and backups, so",
    );
    // Only a Calendar disconnect carries the calendar write note.
    expect(
      googleGrantNote({
        service: "contacts",
        email: "me@example.com",
        keptFor: ["calendar"],
        calendarWrite: true,
      }),
    ).not.toContain("change its calendar events");
  });

  // The contacts grant outlives the choice (`contacts_write_granted`): whichever service leaves, the
  // access Google keeps can still change contacts, and the note says so.
  it("says when the access Google keeps includes changing contacts, whichever service left", () => {
    for (const service of ["calendar", "drive", "contacts"] as const) {
      const out = googleGrantNote({
        service,
        email: "me@example.com",
        keptFor: service === "drive" ? ["calendar"] : ["drive"],
        contactsWrite: true,
      });
      expect(out, service).toContain(
        "so Google keeps PM's access to it, including the permission to change its contacts you gave when you turned on sending. To remove",
      );
    }
    // Nothing is claimed when sending was never granted.
    expect(
      googleGrantNote({
        service: "drive",
        email: "me@example.com",
        keptFor: ["calendar"],
        contactsWrite: false,
      }),
    ).not.toContain("change its contacts");
  });

  it("names both permissions when a Calendar disconnect kept editing and sending", () => {
    expect(
      googleGrantNote({
        service: "calendar",
        email: "me@example.com",
        keptFor: ["drive"],
        calendarWrite: true,
        contactsWrite: true,
      }),
    ).toContain(
      "including the permission to change its calendar events you gave when you turned on editing and the permission to change its contacts you gave when you turned on sending.",
    );
  });
});
