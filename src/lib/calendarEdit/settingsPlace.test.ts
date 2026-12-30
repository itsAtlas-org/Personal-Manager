// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pop-out Calendar has no Settings of its own. A sentence there that said "Turn it on in
// Settings › Connectors" pointed at nothing in that window, so in the pop-out the same sentences say
// whose Settings they mean. The main window's wording is unchanged.

import { afterEach, describe, expect, it } from "vitest";
import type { ScopeRow, WriteOutcome } from "../types";
import {
  CREATE_CHANGED,
  CREATE_LOST,
  createText,
  deleteText,
  endsRetry,
  loadText,
  moveBackText,
  moveText,
  notMovedText,
  notMovedUnreadText,
  outcomeText,
  replyText,
  reasonText,
  retryAfter,
  saveBackText,
} from "./editReasons";
import { rowsOf, type ReadyChoices } from "./saveChoices";
import { inCalendarPopOut, placedForThisWindow, settingsPlace } from "./settingsPlace";

/** Make this webview the pop-out Calendar, the way popout.rs opens it. */
function asPopOut() {
  window.history.replaceState({}, "", "/?window=calendar");
}

afterEach(() => {
  window.history.replaceState({}, "", "/");
});

const offered = (token: string): ScopeRow => ({ row: "offered", warnings: [], token });
const ready = (this_: ScopeRow): ReadyChoices => ({
  outcome: "ready",
  this: this_,
  following: offered("f"),
  all: offered("a"),
});

describe("where a calendar sentence sends you", () => {
  it("names the place plainly in the main window, with the sentence's own arrow", () => {
    expect(inCalendarPopOut()).toBe(false);
    expect(settingsPlace("Connectors")).toBe("Settings › Connectors");
    expect(settingsPlace("Connectors", "→")).toBe("Settings → Connectors");
  });

  it("says it is PM's main window when asked from the pop-out", () => {
    asPopOut();
    expect(inCalendarPopOut()).toBe(true);
    expect(settingsPlace("Connectors")).toBe("PM's main window (Settings › Connectors)");
    expect(settingsPlace("Connectors", "→")).toBe("PM's main window (Settings → Connectors)");
  });

  it("is not fooled by the briefing window or an unrelated query", () => {
    window.history.replaceState({}, "", "/?window=briefing&x=calendar");
    expect(inCalendarPopOut()).toBe(false);
    expect(settingsPlace("Connectors")).toBe("Settings › Connectors");
  });

  it("rewords a whole sentence only in the pop-out, and leaves one that names no such place alone", () => {
    const said = "Turn it on in Settings › Connectors › Google Calendar.";
    expect(placedForThisWindow(said)).toBe(said);
    asPopOut();
    expect(placedForThisWindow(said)).toBe(
      "Turn it on in PM's main window (Settings › Connectors › Google Calendar).",
    );
    expect(placedForThisWindow("Turn it on in Settings › Connectors › Apple (iCloud).")).toBe(
      "Turn it on in PM's main window (Settings › Connectors › Apple (iCloud)).",
    );
    expect(placedForThisWindow("Nothing to change here.")).toBe("Nothing to change here.");
  });

  // The backend's own sentences (NOT_SYNCED, CREATE_NOT_SYNCED and TRANSFER_NOT_SYNCED in
  // calendar_edit.rs) cannot know which window will show them, so the pop-out words them as shown.
  it("rewords what only the backend says, where the pop-out shows it", () => {
    const notSynced =
      "PM doesn't sync this calendar, so it won't create events in it. Choose it in Settings › Connectors first.";
    const failed: WriteOutcome = { outcome: "failed", message: notSynced };
    expect(outcomeText(failed).text).toBe(notSynced);
    expect(loadText({ outcome: "failed", message: notSynced })).toBe(notSynced);
    asPopOut();
    const there =
      "PM doesn't sync this calendar, so it won't create events in it. Choose it in PM's main window (Settings › Connectors) first.";
    expect(outcomeText(failed).text).toBe(there);
    expect(loadText({ outcome: "failed", message: notSynced })).toBe(there);
    // The outcome PM holds is not reworded: a retry compares its message with the backend's own.
    expect(failed.message).toBe(notSynced);
  });

  // Each of these puts a backend message on screen. In the pop-out none may still send the person
  // to a Settings that window does not have, and none may say "PM's main window" twice.
  it("rewords the backend's sentence once in every place the pop-out can show it", () => {
    const transfer =
      "PM doesn't sync that calendar, so it won't put the event there. Choose it in Settings › Connectors first.";
    const failed: WriteOutcome = { outcome: "failed", message: transfer };
    const notMoved: WriteOutcome = { outcome: "not_moved", message: transfer, warnings: [] };
    const refused = ready({ row: "refused", message: transfer });
    const shown = (): string[] => [
      outcomeText(failed).text,
      outcomeText(notMoved).text,
      deleteText(failed, "Standup").text,
      deleteText(notMoved, "Standup").text,
      replyText(failed, "yes", null).text,
      saveBackText(failed, "Standup").text,
      moveText(failed, "Standup", "Tuesday", null).text,
      moveText(notMoved, "Standup", "Tuesday", null).text,
      moveBackText(failed, "Standup").text,
      createText(failed, "Standup", false).text,
      createText(failed, "Standup", true).text,
      loadText({ outcome: "failed", message: transfer }),
      // The editor's Save builds its banner from these two.
      notMovedText(transfer, "Work"),
      notMovedUnreadText(transfer, "Work"),
      rowsOf(refused, "save")[0].detail,
    ];
    for (const text of shown()) expect(text).toContain("in Settings › Connectors first.");
    asPopOut();
    for (const text of shown()) {
      expect(text).toContain("in PM's main window (Settings › Connectors) first.");
      expect(text.split("PM's main window").length).toBe(2);
    }
  });

  // A retry is decided on the backend's own words, never on what the screen says. The one create
  // message that names Settings (CREATE_NOT_SYNCED in calendar_edit.rs) leaves its retry token in
  // place, so Check again can finish the event: the pop-out rewords it on screen only.
  it("rewords a held create's message in the pop-out and leaves its retry token alone", () => {
    const stopped =
      "PM doesn't sync this calendar any more, so it won't send this new event again. PM may already have made it: choose the calendar in Settings › Connectors and Check again, or look for it in Google Calendar before creating it again, so it isn't made twice.";
    const held: WriteOutcome = { outcome: "failed", message: stopped };
    asPopOut();
    expect(createText(held, "Standup", true).text).toContain(
      "choose the calendar in PM's main window (Settings › Connectors) and Check again",
    );
    expect(held.message).toBe(stopped);
    expect(endsRetry(held)).toBe(false);
    expect(retryAfter("tok", held)).toBe("tok");
    for (const message of [CREATE_LOST, CREATE_CHANGED]) {
      const lost: WriteOutcome = { outcome: "failed", message };
      expect(endsRetry(lost)).toBe(true);
      expect(retryAfter("tok", lost)).toBeNull();
    }
  });

  it("carries through to the reason an event can't be changed", () => {
    expect(reasonText("editing_off")).toBe(
      "Editing isn't on for this Google account. Turn it on in Settings › Connectors › Google Calendar.",
    );
    asPopOut();
    expect(reasonText("editing_off")).toBe(
      "Editing isn't on for this Google account. Turn it on in PM's main window (Settings › Connectors › Google Calendar).",
    );
  });
});
