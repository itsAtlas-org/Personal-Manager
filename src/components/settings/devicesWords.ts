// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a linked device is doing, in words (the Dev tab, "Linked phone").

import { say } from "../../kit/lib/words";
import type { LinkDifference, LinkedDevice } from "../../lib/types";

/** A code that nobody has used yet. */
export const isWaiting = (d: LinkedDevice) => d.stage === "inviting" || d.stage === "joining";

/** Whether the person has to do something before the two meet again. */
export const isDown = (d: LinkedDevice) => d.elsewhere || d.phase === "stopped";

export function linkText(d: LinkedDevice, name: string): string {
  if (d.elsewhere)
    return say(
      "This vault was linked on another computer. Remove the device and link it again here.",
    );
  if (d.trouble)
    return say("Something went wrong: {reason}. PM tries again.", { reason: d.trouble });
  switch (d.phase) {
    case "open":
      if (d.route === "relay")
        return d.up_to_date
          ? say("Connected the long way. Everything is up to date.")
          : say("Connected the long way. Catching up…");
      return d.up_to_date
        ? say("Connected. Everything is up to date.")
        : say("Connected. Catching up…");
    case "stopped":
      if (d.why === "version")
        return say("The two need the same version of PM. Update the older one.");
      return say("{device} doesn’t know this link any more. Remove it and link it again.", {
        device: name,
      });
    case "paused":
      return say("Resting.");
  }
  switch (d.why) {
    case "helper_unreachable":
      return say("This computer is offline.");
    case "other_paused":
      return say("{device} is resting. It goes on when PM is opened there.", { device: name });
    case "no_direct_path":
    case "direct_path_lost":
      return say(
        "Both are online, and there is no direct way between them yet. Nothing is sent, and PM keeps trying.",
      );
    default:
      return say("{device} isn’t reachable right now.", { device: name });
  }
}

export function differenceName(d: LinkDifference): string {
  if (d.name) return d.name;
  switch (d.kind) {
    case "task":
      return say("A task");
    case "project":
      return say("A project");
    case "milestone":
      return say("A milestone");
    case "card":
      return say("A card on the Pinboard");
    default:
      return say("A list of tasks");
  }
}

/** The part of a thing that both had changed. */
export function differencePart(d: LinkDifference): string {
  switch (d.field) {
    case "title":
    case "label":
    case "name":
      return say("name");
    case "why":
    case "note":
    case "text":
      return say("text");
    case "project_name":
    case "project":
      return say("project");
    case "deadline":
    case "due_date":
      return say("deadline");
    case "do_start":
    case "do_end":
      return say("planned time");
    case "status":
    case "state":
      return say("status");
    case "colour":
    case "color":
    case "style":
      return say("colour");
    default:
      return say("a detail");
  }
}
