// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The calendar changes made without a connection (#1723), as the calendar shows them: which there are, what
// each one says, and the answers a question of PM's can have. PM's backend keeps and sends them
// (`commands/calendar_edit/waiting.rs`), and `useEventWrites.ts` reads and answers them.

import { say } from "../../kit/lib/words";
import type { WaitingMark } from "../../kit/lib/calendar-layout";
import type { CalendarEvent, ClashField, WaitingAnswer, WaitingChange } from "../types";
import { sayFor } from "./serviceWords";

/** `events`, each one with a change that waits marked so the grid draws it as not sent yet. An event
 *  without one is the same object. */
export function markWaiting(
  events: CalendarEvent[],
  changes: readonly WaitingChange[],
): CalendarEvent[] {
  if (changes.length === 0) return events;
  const of = new Map<string, WaitingMark>(changes.map((c) => [c.event_id, c.state]));
  return events.map((ev) => {
    const waits = of.get(ev.id);
    return waits ? { ...ev, waits } : ev;
  });
}

/** What a change is, in two words. */
export function waitingKind(change: WaitingChange): string {
  switch (change.kind) {
    case "new":
      return say("New event");
    case "edit":
      return say("Changed");
    case "delete":
      return say("Deleted");
  }
}

/** Why PM asks, or what it waits for. */
export function waitingText(change: WaitingChange): string {
  return sayFor(change.calendar_id)(inGooglesWords(change));
}

function inGooglesWords({ kind, state, why, message, repeats }: WaitingChange): string {
  if (state === "waiting") {
    if (why === "signed_out") {
      return say("Waits until you sign in to Google again, in Settings › Connectors.");
    }
    return repeats
      ? say(
          "Not in Google Calendar yet: PM sends it by itself once there's a connection. Until then only the first time shows.",
        )
      : say("Not in Google Calendar yet: PM sends it by itself once there's a connection.");
  }
  switch (why) {
    case "old":
      return say(
        "This has waited for more than a day. Should PM still send it to Google Calendar?",
      );
    case "restored":
      return say(
        "This comes from a backup, and may have been sent already. Should PM send it to Google Calendar?",
      );
    case "changed":
      return kind === "delete"
        ? say("It was changed in Google after you deleted it here. Delete it anyway?")
        : say("This was also changed in Google meanwhile. Choose what to keep.");
    case "gone":
      return say("It was deleted in Google meanwhile. Make it again with your change?");
    case "guests":
      return say("It has guests in Google now. Should Google email them about your change?");
    default:
      return message ?? say("Google didn't take this change.");
  }
}

/** A way to answer, as a button. `main`: the one drawn as such. */
export interface WaitingChoice {
  label: string;
  answer: WaitingAnswer;
  main?: boolean;
}

/** The buttons under a change. Letting it go is always one, and the only one for a change that just
 *  waits. Where both sides changed fields, the choices of those come first (`clashes`), so sending has a
 *  button of its own there. */
export function waitingChoices(change: WaitingChange): WaitingChoice[] {
  const takeBack: WaitingChoice = {
    label: change.kind === "delete" ? say("Keep the event") : say("Take it back"),
    answer: { say: "take_back" },
  };
  if (change.state === "waiting") return [takeBack];
  switch (change.why) {
    case "changed":
      return change.kind === "delete"
        ? [{ label: say("Delete it"), answer: { say: "send" }, main: true }, takeBack]
        : [takeBack];
    case "gone":
      return [{ label: say("Make it again"), answer: { say: "again" }, main: true }, takeBack];
    case "guests":
      return [
        {
          label: say("Email the guests"),
          answer: { say: "notify", notify: "all" },
          main: true,
        },
        { label: say("Don't email"), answer: { say: "notify", notify: "none" } },
        takeBack,
      ];
    case "old":
    case "restored":
      return [{ label: say("Send it"), answer: { say: "send" }, main: true }, takeBack];
    default:
      return [{ label: say("Try again"), answer: { say: "send" }, main: true }, takeBack];
  }
}

const FIELDS: Record<ClashField, string> = {
  summary: say("Title"),
  location: say("Location"),
  description: say("Description"),
  time: say("When"),
  show_as: say("Shows as"),
  visibility: say("Visibility"),
  colour: say("Colour"),
  reminders: say("Notifications"),
};

export const clashName = (field: ClashField): string => FIELDS[field];
