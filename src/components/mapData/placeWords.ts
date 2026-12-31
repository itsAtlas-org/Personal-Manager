// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM's "Map data" window says of the lists that place people on the map (#1269): which there are to
// choose from, how big each is and how many people it is for. Each is called what it is, since a country by
// its name alone reads as the map of it. Pure. The lists are GeoNames' (`src-tauri/src/map_data/lists.rs`).

import { formatBytes, formatDateFull } from "../../lib/format";
import type { MapDataInfo, PeopleCountry, PlaceListInfo } from "../../lib/types";
import { appLanguage, say, sayCount } from "../../kit/lib/words";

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
  /** It was asked for: it is being downloaded, or waits for the one that is. */
  coming: "now" | "waiting" | null;
  /** Why it didn't come the last time. */
  missed: string | null;
}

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

const byCountryName = (a: string, b: string) =>
  countryName(a).localeCompare(countryName(b), appLanguage()) || a.localeCompare(b);

/** What a list is called wherever it is named. */
export const listTitle = (name: string) =>
  name === TOWNS
    ? say("List of towns: the whole world")
    : say("Postcode list: {name}", { name: countryName(name) });

/** The rows, in the order they are shown: the country asked for, the ones people are in, the others that are
 *  here, asked for or `added` by the person, and the towns. A row keeps its place while its list comes in. */
export function placeRows(
  counts: readonly PeopleCountry[] | null,
  { lists, listsComing, listsMissed }: Pick<MapDataInfo, "lists" | "listsComing" | "listsMissed">,
  asked?: string,
  added: readonly string[] = [],
): PlaceListRow[] {
  const others = [
    ...lists.map((list) => list.name),
    ...listsComing,
    ...listsMissed.map((list) => list.name),
    ...added,
  ].filter((name) => name !== TOWNS);
  const names = new Set([
    ...(asked === undefined ? [] : [asked]),
    ...(counts ?? []).map((c) => c.code),
    ...others.sort(byCountryName),
    TOWNS,
  ]);
  return [...names].map((name) => ({
    name,
    title: listTitle(name),
    people:
      name === TOWNS || counts === null ? null : (counts.find((c) => c.code === name)?.people ?? 0),
    here: lists.find((list) => list.name === name) ?? null,
    coming: listsComing[0] === name ? "now" : listsComing.includes(name) ? "waiting" : null,
    missed: listsMissed.find((list) => list.name === name)?.why ?? null,
  }));
}

/** The countries there is a list for, by name, without the ones that have a row already. */
export function otherCountries(
  rows: readonly PlaceListRow[],
  { listCountries }: Pick<MapDataInfo, "listCountries">,
): { code: string; name: string }[] {
  const there = new Set(rows.map((row) => row.name));
  return listCountries
    .filter((code) => !there.has(code))
    .sort(byCountryName)
    .map((code) => ({ code, name: countryName(code) }));
}

/** What a row says under its title. */
export function rowWords({ name, people, here }: PlaceListRow): string {
  const who =
    name === TOWNS
      ? say("For an address without a postcode, and for where someone is now")
      : people === null
        ? say("PM couldn't count the people there")
        : people === 0
          ? say("It helps once somebody has an address there")
          : say("{people} with a postcode or a region there", {
              people: sayCount(people, "{n} person", "{n} people"),
            });
  if (here) {
    const at = formatDateFull(new Date(here.at).toISOString());
    return say("{who}. {bytes} on this computer, downloaded {at}.", {
      who,
      bytes: formatBytes(here.bytes),
      at,
    });
  }
  const about = ABOUT_BYTES[name];
  return about
    ? say("{who}. About {about} to download.", { who, about: formatBytes(about) })
    : say("{who}. {mostbytes} to download at most, and usually far less.", {
        who,
        mostbytes: formatBytes(MOST_BYTES),
      });
}

/** What the lists that are ticked come to, beside the button that downloads them. */
export function totalWords(names: readonly string[]): string {
  if (names.length === 0) return say("Tick the lists you want.");
  const all = sayCount(names.length, "{n} list", "{n} lists");
  const known = names.flatMap((name) => ABOUT_BYTES[name] ?? []);
  const about = say("about {size}", {
    size: formatBytes(known.reduce((sum, bytes) => sum + bytes, 0)),
  });
  const unknown = names.length - known.length;
  if (unknown === 0) return say("{all}, {about}.", { all, about });
  const most = sayCount(
    unknown,
    "{mostbytes} at most, and usually far less",
    "{mostbytes} at most each, and usually far less",
    { mostbytes: formatBytes(MOST_BYTES) },
  );
  return known.length === 0
    ? say("{all}, {about}.", { all, about: most })
    : say("{all}: {about}, and {unknown} more of {most}.", { all, about, unknown, most });
}
