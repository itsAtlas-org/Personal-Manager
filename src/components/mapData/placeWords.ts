// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM's "Map data" window says of the world's postcodes and towns, which place people on the map (#1269).
// The person downloads them as one thing. GeoNames has them in five files, which show here only while they
// come in and where one didn't. Pure. (`src-tauri/src/map_data/lists.rs`)

import { formatBytes, formatDateFull } from "../../lib/format";
import type { MapDataInfo } from "../../lib/types";
import { appLanguage, say } from "../../kit/lib/words";

const MB = 1024 * 1024;
/** GeoNames' files, by the names the backend gives them, and about how big each was on 31-12-2026
 *  (`ALL` in `lists.rs`). The file of the world has only the first half of the codes of the other three
 *  countries, which have one of their own. */
const PARTS: Record<string, number> = {
  towns: 13 * MB,
  world: 19 * MB,
  GB: 14 * MB,
  NL: 3.5 * MB,
  CA: 6 * MB,
};
/** What PM makes of them all takes up about this much, looked at on the same day. */
const SIZE_HERE = 223 * MB;
export const PART_COUNT = Object.keys(PARTS).length;

let regionNames: Intl.DisplayNames | null = null;
/** A country's name, or its two letters where the computer knows none. */
export function countryName(code: string): string {
  try {
    regionNames ??= new Intl.DisplayNames([appLanguage()], { type: "region" });
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** What one of the files is called, where it is named at all. */
export function partTitle(name: string): string {
  if (name === "towns") return say("The world's towns");
  if (name === "world") return say("The world's postcodes");
  return say("Postcodes: {name}", { name: countryName(name) });
}

type Lists = Pick<MapDataInfo, "lists" | "listsToGet" | "listsComing" | "listsMissed">;

/** How they stand: none is here, some are, all are, or they are on their way. */
export type PlaceState = "none" | "some" | "all" | "coming";
export function placeState({ lists, listsToGet, listsComing }: Lists): PlaceState {
  if (listsComing.length > 0) return "coming";
  if (listsToGet.length === 0) return "all";
  return lists.length > 0 ? "some" : "none";
}

/** How many of the files are here. */
export const partsHere = ({ lists }: Pick<Lists, "lists">) =>
  lists.filter((list) => list.name in PARTS).length;

/** What stands beside the button. */
export function placeWords(info: Lists): string {
  const about = formatBytes(info.listsToGet.reduce((sum, name) => sum + (PARTS[name] ?? 0), 0));
  const bytes = formatBytes(info.lists.reduce((sum, list) => sum + list.bytes, 0));
  switch (placeState(info)) {
    case "coming":
      return say("Downloading… {here} of {all} parts are here.", {
        here: partsHere(info),
        all: PART_COUNT,
      });
    case "none":
      return say(
        "Not on this computer yet. About {about} to download, and about {size} once it's here.",
        {
          about,
          size: formatBytes(SIZE_HERE),
        },
      );
    case "some":
      return say("A part is here, {bytes}. The rest is about {about} to download.", {
        bytes,
        about,
      });
    case "all": {
      // The oldest, since the others are at least as new.
      const at = Math.min(...info.lists.map((list) => list.at));
      return say("All on this computer, {bytes}, downloaded {at}.", {
        bytes,
        at: formatDateFull(new Date(at).toISOString()),
      });
    }
  }
}

/** Why a file didn't come, for each that didn't. */
export const missedWords = ({ listsMissed }: Pick<Lists, "listsMissed">): string[] =>
  listsMissed.map(({ name, why }) => say("{part}: {why}", { part: partTitle(name), why }));
