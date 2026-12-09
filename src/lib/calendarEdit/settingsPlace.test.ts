// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pop-out Calendar has no Settings of its own. A sentence there that said "Turn it on in
// Settings › Connectors" pointed at nothing in that window, so in the pop-out the same sentences say
// whose Settings they mean. The main window's wording is unchanged.

import { afterEach, describe, expect, it } from "vitest";
import type { WriteOutcome } from "../types";
import { loadText, outcomeText, reasonText } from "./editReasons";
import { inCalendarPopOut, placedForThisWindow, settingsPlace } from "./settingsPlace";

/** Make this webview the pop-out Calendar, the way popout.rs opens it. */
function asPopOut() {
  window.history.replaceState({}, "", "/?window=calendar");
}

afterEach(() => {
  window.history.replaceState({}, "", "/");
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
