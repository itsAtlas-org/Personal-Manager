// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How a linked device is doing, in words (the Dev tab, "Linked phone").

import { say } from "../../kit/lib/words";
import type { LinkDifference, LinkedDevice, LinkedDevices } from "../../lib/types";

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

/** What to try while the two aren't connected, or keep losing each other: the most likely first. PM sees only
 *  this computer's networks, never the phone's. */
export function linkTips(d: LinkedDevice, all: Pick<LinkedDevices, "here" | "relay">): string[] {
  const { vpn, mesh, drops } = all.here;
  const often = drops > 2;
  if (d.elsewhere || d.trouble || d.phase === "stopped" || d.phase === "paused") return [];
  if (d.phase === "open" && !often) return [];
  const tips: string[] = [];
  if (often)
    tips.push(
      say(
        "The connection was lost {count} times in the last half hour. A phone that changes between Wi-Fi and mobile data does that, and so does a VPN that starts again.",
        { count: drops },
      ),
    );
  if (d.phase === "open") return tips;
  switch (d.why) {
    case "helper_unreachable":
      tips.push(
        vpn
          ? say(
              "If the web works here, this network or the VPN keeps PM from the helper that lets the two meet. Try once without the VPN.",
            )
          : say(
              "If the web works here, this network keeps PM from the helper that lets the two meet. A firewall can do that.",
            ),
      );
      break;
    case "no_direct_path":
    case "direct_path_lost":
      if (mesh)
        tips.push(
          say(
            "A private network such as Meshnet is on here. Check that it is on at the phone too, and that each may reach the other there.",
          ),
        );
      if (vpn)
        tips.push(
          say(
            "A VPN is on here, and most let no other device through. In the VPN’s app you can leave PM out of it, often called split tunnelling.",
          ),
        );
      tips.push(
        say(
          "If a VPN is on at the phone, leave PM out of it there, or try without it. Some mobile networks let nothing through either, and the same Wi-Fi nearly always works.",
        ),
      );
      if (!mesh)
        tips.push(
          say(
            "A private network between your own devices helps nearly everywhere: NordVPN’s Meshnet or Tailscale, on both.",
          ),
        );
      tips.push(
        all.relay
          ? say("“Allow the long way” is on here. It has to be on at the phone too.")
          : say("Or switch on “Allow the long way”, here and on the phone."),
      );
      break;
    default:
      tips.push(
        vpn
          ? say(
              "Open PM on the phone and see what it says there. Then try once without the VPN here.",
            )
          : say("Open PM on the phone and see what it says there."),
      );
  }
  return tips;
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
