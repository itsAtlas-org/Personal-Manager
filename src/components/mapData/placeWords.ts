// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM's "Map data" window says of the lists that place people on the map (#1269): which there are to
// choose from, how big each is and how many people it is for. Pure. The lists are GeoNames'
// (`src-tauri/src/map_data/lists.rs`).

import { formatBytes, formatDateFull } from "../../lib/format";
import type { PeopleCountry, PlaceListInfo } from "../../lib/types";
import { plural } from "../mods/uninstallNote";

/** The list of the world's towns, by the name the backend gives it. */
export const TOWNS = "towns";

const MB = 1024 * 1024;
/** About how big GeoNames' own files were on 24-12-2026, where that was looked at. */
const ABOUT_BYTES: Record<string, number> = {
  [TOWNS]: 13 * MB,
  GB: 14 * MB,
  NL: 3.5 * MB,
  IN: 1.7 * MB,
  US: 0.6 * MB,
  DE: 0.4 * MB,
};
/** The most PM takes of any (Rust `source::MAX_LIST`). */
const MOST_BYTES = 32 * MB;

/** One list there is to download, or that is here. */
export interface PlaceListRow {
  name: string;
  title: string;
  /** How many people it could place, or null where that isn't counted or couldn't be. */
  people: number | null;
  here: PlaceListInfo | null;
}

let regionNames: Intl.DisplayNames | null = null;
/** A country's name, or its two letters where the computer knows none. */
export function countryName(code: string): string {
  try {
    regionNames ??= new Intl.DisplayNames(["en"], { type: "region" });
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The rows, in the order they are shown: the country asked for, the ones people are in, the others that
 *  are here, and the towns. Nothing else is offered: a list for a country nobody is in is no use. */
export function placeRows(
  counts: readonly PeopleCountry[] | null,
  lists: readonly PlaceListInfo[],
  asked?: string,
): PlaceListRow[] {
  const names = new Set([
    ...(asked === undefined ? [] : [asked]),
    ...(counts ?? []).map((c) => c.code),
    ...lists.map((list) => list.name).filter((name) => name !== TOWNS),
    TOWNS,
  ]);
  return [...names].map((name) => ({
    name,
    title: name === TOWNS ? "Towns of the world" : countryName(name),
    people:
      name === TOWNS || counts === null ? null : (counts.find((c) => c.code === name)?.people ?? 0),
    here: lists.find((list) => list.name === name) ?? null,
  }));
}

/** What a row says under its title. */
export function rowWords({ name, people, here }: PlaceListRow): string {
  const who =
    name === TOWNS
      ? "For an address without a postcode, and for where someone is now"
      : people === null
        ? "PM couldn't count the people there"
        : people === 0
          ? "No one there needs this list"
          : `${plural(people, "person", "people")} with a postcode or a region there`;
  if (here) {
    const at = formatDateFull(new Date(here.at).toISOString());
    return `${who}. ${formatBytes(here.bytes)} on this computer, downloaded ${at}.`;
  }
  const about = ABOUT_BYTES[name];
  return about
    ? `${who}. About ${formatBytes(about)} to download.`
    : `${who}. ${formatBytes(MOST_BYTES)} to download at most, and usually far less.`;
}
