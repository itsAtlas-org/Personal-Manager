// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one line under the map: what the person should know first about what they see, and the button that
// helps. Never more than one, however much went wrong.

import { isInside } from "../map/view";
import { CODE, DEEPEST_ZOOM, type Area, type PmError } from "./pm";
import { hasSource, isUndecided, showsTravels, type MapState } from "./store";
import { say } from "../../../../src/kit/lib/words";

export interface Notice {
  text: string;
  /** What the button does: ask again, open PM's window, open it on the part in view, or leave it at that. */
  action?: { does: "retry" | "window" | "area" | "leave"; label: string };
  /** It says that part of the map isn't there. */
  isAbsentPart?: true;
  /** The list of people says it too, where that is open. */
  isInList?: true;
}

const RETRY = { does: "retry", label: say("Try again") } as const;
const WINDOW = { does: "window", label: say("Map data") } as const;

/** The areas in this state that the middle of the map is in. */
function areasHere({ status, view: { lng, lat } }: MapState, state: Area["state"]): Area[] {
  return (status?.areas ?? []).filter(
    (area) => area.state === state && isInside(area.bounds, lng, lat),
  );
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

const ABOUT = {
  map: { show: say("show map data"), use: say("use map data") },
  people: { show: say("show people on the map"), use: say("see where people live") },
  travels: { show: say("show where you've been"), use: say("see where you've been") },
  own: { show: say("show your places"), use: say("see your places") },
};

/** What stops the map, or what is on it, whichever call met it. */
function blocked(problem: PmError, about: keyof typeof ABOUT): Notice | null {
  if (problem.gone) {
    return { text: say("World Map lost its connection to PM. Close this tab and open it again.") };
  }
  if (problem.code === CODE.unknownCall) {
    return {
      text: say("This version of PM can't {show}. Update PM, then open this tab again.", {
        show: ABOUT[about].show,
      }),
    };
  }
  if (problem.code === CODE.permissionOff) {
    return {
      text: say("World Map isn't allowed to {use}. You can allow it in PM's Mods tab.", {
        use: ABOUT[about].use,
      }),
      action: RETRY,
    };
  }
  return null;
}

/** Why nobody is on the map while people are shown; null when somebody is, or PM couldn't say. */
export function whyNobody({ showPeople, spots, hidden, peopleProblem }: MapState): string | null {
  if (!showPeople || peopleProblem) return null;
  if (!spots) return say("Looking up where people are…");
  if (spots.length === 0) return say("Nobody in PM's People tab has an address yet.");
  const shown = spots.filter(({ group }) => !hidden.includes(group));
  if (shown.length === 0) return say("Nobody has a place of the kinds you chose.");
  if (shown.every(({ position }) => position === null)) {
    return say("PM couldn't put any of the addresses on the map yet.");
  }
  return null;
}

/** Why there is no line, or no hotspot, while they are shown; null when there is, or PM couldn't say. */
export function whyNoTravels(state: MapState): string | null {
  const { showRoutes, showSpots, travels, travelsProblem } = state;
  if (!showsTravels(state) || travelsProblem) return null;
  if (!travels) return say("Looking up where you've been…");
  const hasRoutes = travels.some(({ routes }) => routes.length > 0);
  const hasSpots = travels.some(({ spots }) => spots.length > 0);
  if (!hasRoutes && !hasSpots) {
    return say(
      "Your flights and places come from the Travel mod. Add some there, or open it once if you have.",
    );
  }
  if (showRoutes && !hasRoutes) return say("Travel knows of no flight of yours yet.");
  if (showSpots && !hasSpots) return say("Travel knows of no place you've been to yet.");
  return null;
}

/** Why none of their own places is there while those are shown; null when one is, or PM couldn't say. */
export function whyNoOwn({ showOwn, own, ownProblem }: MapState): string | null {
  if (!showOwn || ownProblem || (own && own.length > 0)) return null;
  return own
    ? say("PM knows none of your places yet. Add them in the Teach tab, under Your places.")
    : say("Looking up your places…");
}

export function noticeFor(state: MapState, isListOpen: boolean): Notice | null {
  const map = aboutMap(state);
  const nobody = whyNobody(state);
  // Without the list this line alone says it, and that matters more than a part of the map that isn't there.
  const isFirst = map === null || (!isListOpen && map.isAbsentPart === true);
  if (nobody !== null && isFirst) return { text: nobody, isInList: true };
  const nothing = whyNoTravels(state) ?? whyNoOwn(state);
  if (nothing !== null && (map === null || map.isAbsentPart)) return { text: nothing };
  return map ?? aboutArea(state);
}

/** Streaming is on, and the person said that they want an area on this computer too. */
function aboutArea({ status, wantsArea }: MapState): Notice | null {
  return wantsArea === "too" && status?.streaming
    ? {
        text: say(
          "The map is streamed now. To keep a place on your computer too, go close to it, then choose Download this area.",
        ),
        action: { does: "leave", label: say("Not now") },
      }
    : null;
}

function aboutMap(state: MapState): Notice | null {
  const { status, statusProblem, windowProblem, drawProblem, missing } = state;
  const { peopleProblem, travelsProblem, ownProblem } = state;
  if (statusProblem) {
    return (
      blocked(statusProblem, "map") ?? {
        text: say("PM couldn't say what map data you have."),
        action: RETRY,
      }
    );
  }
  if (windowProblem) {
    const { window, error } = windowProblem;
    if (window === "person") {
      return (
        blocked(error, "people") ?? { text: say("PM couldn't open its People tab. Try once more.") }
      );
    }
    // PM says "too fast" while something else of its own is open, and to a mod that calls too much.
    const text =
      error.code === CODE.tooFast
        ? say(
            "PM couldn't open its Map data window just now. If something else is open in PM, close it, then try again.",
          )
        : say("PM couldn't open its Map data window. Try once more.");
    return blocked(error, "map") ?? { text };
  }
  if (peopleProblem) {
    return (
      blocked(peopleProblem, "people") ?? {
        text: say("PM couldn't say where people are."),
        action: RETRY,
      }
    );
  }
  if (travelsProblem) {
    return (
      blocked(travelsProblem, "travels") ?? {
        text: say("PM couldn't say where you've been."),
        action: RETRY,
      }
    );
  }
  if (ownProblem) {
    return (
      blocked(ownProblem, "own") ?? {
        text: say("PM couldn't say what your places are."),
        action: RETRY,
      }
    );
  }
  if (!status) return null;
  if (missing.failed) {
    return (
      (drawProblem && blocked(drawProblem, "map")) ?? {
        text: say("Part of the map didn't load."),
        action: RETRY,
      }
    );
  }
  if (missing.held) {
    if (state.showPeople) {
      return {
        text: say(
          "Streets aren't streamed while people are shown, so no one learns whose street you're looking at.",
        ),
        action: WINDOW,
      };
    }
    if (showsTravels(state)) {
      return {
        text: say(
          "Streets aren't streamed while your travels are shown, so no one learns which streets you know.",
        ),
        action: WINDOW,
      };
    }
    return state.showOwn
      ? {
          text: say(
            "Streets aren't streamed while your places are shown, so no one learns which streets are yours.",
          ),
          action: WINDOW,
        }
      : {
          text: say(
            "PM still holds streets back, because people, your travels or your places were shown. If trying again is no use, open this tab again.",
          ),
          action: RETRY,
        };
  }
  if (missing.unavailable !== "none") {
    if (isUndecided(status) && !state.hasPieces) {
      // Until they say that they want an area, the first choice says it all.
      return state.wantsArea === "only"
        ? { text: say("Go to the place you want on this outline, then choose Download this area.") }
        : null;
    }
    if (areasHere(state, "downloading").length > 0) {
      return {
        text: say("This part is still being downloaded."),
        action: WINDOW,
        isAbsentPart: true,
      };
    }
    const hasOnlyLost = !isUndecided(status) && !hasSource(status);
    if (hasOnlyLost || isLostHere(state)) {
      return {
        text: say(
          "PM can't find the map data you downloaded. If you keep it on a drive, connect the drive.",
        ),
        action: WINDOW,
        isAbsentPart: true,
      };
    }
    let text = say("Some of this part isn't on your computer.");
    if (missing.unavailable === "all") {
      text = isOnlyCoarser(state)
        ? say("Closer detail of this part isn't on your computer.")
        : say("This part isn't on your computer.");
    }
    return { text, action: { does: "area", label: say("Get this part") }, isAbsentPart: true };
  }
  return null;
}
