// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one line under the map: what the person should know first about what they see, and the button that
// helps. Never more than one, however much went wrong.

import { CODE, DEEPEST_ZOOM, type Area, type PmError } from "./pm";
import { hasSource, isUndecided, type MapState } from "./store";

export interface Notice {
  text: string;
  /** What the button does: ask again, open PM's window, or open it on the part in view. */
  action?: { does: "retry" | "window" | "area"; label: string };
}

const RETRY = { does: "retry", label: "Try again" } as const;
const WINDOW = { does: "window", label: "Map data" } as const;

/** The areas in this state that the middle of the map is in. */
function areasHere({ status, view: { lng, lat } }: MapState, state: Area["state"]): Area[] {
  return (status?.areas ?? []).filter(({ state: its, bounds: [w, s, e, n] }) => {
    // An area across the 180 degree line has its west side east of its east side.
    const isBetween = w <= e ? lng >= w && lng <= e : lng >= w || lng <= e;
    return its === state && isBetween && lat >= s && lat <= n;
  });
}

/** There is an area here, all of it on this computer, but not as close as the map now is. */
const isOnlyCoarser = (state: MapState): boolean =>
  areasHere(state, "ready").some(
    ({ maxZoom }) => maxZoom < Math.min(Math.floor(state.view.zoom), DEEPEST_ZOOM),
  );

/** There is an area here that can't be found, and none on this computer that goes as close: with that one
 *  back, there would be more to see. */
function isLostHere(state: MapState): boolean {
  const ready = areasHere(state, "ready");
  return areasHere(state, "missing").some(
    (lost) => !ready.some(({ maxZoom }) => maxZoom >= lost.maxZoom),
  );
}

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
    // A mod can't open the window again and again: for ten seconds after it was closed, PM says no.
    const text =
      windowProblem.code === CODE.tooFast
        ? "PM can't open its Map data window again so soon after it was closed. Try once more in a few seconds."
        : "PM couldn't open its Map data window. Try once more.";
    return blocked(windowProblem) ?? { text };
  }
  if (!status) return null;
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
    if (isUndecided(status) && !state.hasPieces) {
      // Until they say that they want an area, the first choice says it all.
      return state.wantsArea
        ? { text: "Go to the place you want on this outline, then choose Download this area." }
        : null;
    }
    if (areasHere(state, "downloading").length > 0) {
      return { text: "This part is still being downloaded.", action: WINDOW };
    }
    const hasOnlyLost = !isUndecided(status) && !hasSource(status);
    if (hasOnlyLost || isLostHere(state)) {
      return {
        text: "PM can't find the map data you downloaded. If you keep it on a drive, connect the drive.",
        action: WINDOW,
      };
    }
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
