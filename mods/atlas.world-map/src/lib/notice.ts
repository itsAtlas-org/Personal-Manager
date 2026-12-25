// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one line under the map: what the person should know first about what they see, and the button that
// helps. Never more than one, however much went wrong.

import { CODE, DEEPEST_ZOOM, type PmError } from "./pm";
import { canDraw, type MapState } from "./store";

export interface Notice {
  text: string;
  /** What the button does: ask again, open PM's window, or open it on the part in view. */
  action?: { does: "retry" | "window" | "area"; label: string };
}

const RETRY = { does: "retry", label: "Try again" } as const;
const WINDOW = { does: "window", label: "Map data" } as const;

/** There is an area here, all of it on this computer, but not as close as the map now is. */
const isOnlyCoarser = ({ status, view }: MapState): boolean =>
  status !== null &&
  status.areas.some(({ state, maxZoom, bounds: [w, s, e, n] }) => {
    const { lng, lat } = view;
    // An area across the 180 degree line has its west side east of its east side.
    const isBetween = w <= e ? lng >= w && lng <= e : lng >= w || lng <= e;
    const isCoarser = maxZoom < Math.min(Math.floor(view.zoom), DEEPEST_ZOOM);
    return state === "ready" && isCoarser && isBetween && lat >= s && lat <= n;
  });

/** What stops the map whichever call met it. */
function blocked(problem: PmError): Notice | null {
  if (problem.gone) {
    return { text: "World Map lost its connection to PM. Close this tab and open it again." };
  }
  if (problem.code === CODE.unknownCall) {
    return { text: "This version of PM can't show map data. Update PM, then open this tab again." };
  }
  if (problem.code === CODE.permissionOff) {
    return {
      text: "World Map isn't allowed to use map data. You can allow it in PM's Mods tab.",
      action: RETRY,
    };
  }
  return null;
}

export function noticeFor(state: MapState): Notice | null {
  const { status, statusProblem, windowProblem, drawProblem, missing } = state;
  if (statusProblem) {
    return (
      blocked(statusProblem) ?? { text: "PM couldn't say what map data you have.", action: RETRY }
    );
  }
  if (windowProblem) {
    return (
      blocked(windowProblem) ?? { text: "PM couldn't open its Map data window. Try once more." }
    );
  }
  if (!status) return null;
  if (!canDraw(status)) {
    if (status.areas.some((area) => area.state === "downloading")) {
      return {
        text: "Your area is downloading. The map appears here when it's ready.",
        action: WINDOW,
      };
    }
    if (status.areas.length > 0) {
      return {
        text: "PM can't find the map data you downloaded. If you keep it on a drive, connect the drive.",
        action: WINDOW,
      };
    }
    return null;
  }
  if (missing.failed) {
    return (
      (drawProblem && blocked(drawProblem)) ?? {
        text: "Part of the map didn't load.",
        action: RETRY,
      }
    );
  }
  if (missing.held) {
    return {
      text: "Streets aren't streamed while people are shown, so no one learns whose street you're looking at.",
      action: WINDOW,
    };
  }
  if (missing.unavailable !== "none") {
    let text = "Some of this part isn't on your computer.";
    if (missing.unavailable === "all") {
      text = isOnlyCoarser(state)
        ? "Closer detail of this part isn't on your computer."
        : "This part isn't on your computer.";
    }
    return { text, action: { does: "area", label: "Get this part" } };
  }
  return null;
}
