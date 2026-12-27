// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM's "Map data" window says of an area of the map (#1269): where it is and how big, how it stands,
// and why a part ended. Pure. The limits named here are OpenFreeMap's terms, which Rust keeps to
// (`map_data/download.rs`).

import { formatBytes, formatDateFull } from "../../lib/format";
import type { MapAreaBounds, MapAreaInfo, MapAreaSize } from "../../lib/types";

const KM_PER_DEGREE = 111.2;

/** "3.4" or "38": as exact as a glance needs. */
const km = (n: number) => (n < 10 ? String(Number(n.toFixed(1))) : String(Math.round(n)));

/** What is on the map there, for a person to see that it is the place they meant: its size, and where its
 *  middle is. There is no name in the numbers, and PM asks nobody for one. */
export function areaPlace([west, south, east, north]: MapAreaBounds): string {
  const across = east > west ? east - west : east - west + 360;
  const lat = (south + north) / 2;
  let lon = west + across / 2;
  if (lon > 180) lon -= 360;
  const wide = across * KM_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
  const high = (north - south) * KM_PER_DEGREE;
  const at = (n: number, [plus, minus]: string) =>
    `${Math.abs(n).toFixed(2)}° ${n < 0 ? minus : plus}`;
  return `About ${km(wide)} by ${km(high)} km, around ${at(lat, "NS")}, ${at(lon, "EW")}.`;
}

/** How much a download comes to. */
export function sizeWords({ bytes, parts, tooLarge }: MapAreaSize): string {
  if (tooLarge) return "Too large for one download.";
  const about = `About ${formatBytes(bytes)}`;
  return parts > 1
    ? `${about}, in about ${parts} parts: PM stops a little under OpenFreeMap's 50 MB for one download, so each part is another press.`
    : `${about}.`;
}

/** Said wherever the areas are listed or go, when PM couldn't read all of a list of them. Rust says the same
 *  in "Remove PM data" (`wipe.rs`). */
export const LIST_UNREAD =
  "PM couldn't read all of its list of the areas you downloaded, so files that end in \".mbtiles\" may still be in folders you chose. They aren't encrypted.";

/** Said of the areas wherever they are listed: what one is, and what it needs the internet for. */
export const AREA_IS =
  "An area is the map itself, of one place. Once it's here you can look at it without the internet, as close as you chose.";

/** Whether every square of an area came, and it only isn't in its place yet: nobody is asked for more. */
export const isAllHere = (area: MapAreaInfo) => area.state === "partial" && area.squares >= area.of;

/** Whether PM is just putting one of those in its place. */
export const isBeingPlaced = (area: MapAreaInfo) =>
  area.state === "downloading" && area.squares >= area.of;

/** Whether one of those waits until PM puts it in its place. */
export const isToBePlaced = (area: MapAreaInfo) =>
  area.state === "waiting" && area.squares >= area.of;

/** Whether it was only pressed for: nothing was asked for yet, and nothing put anywhere. */
const isOnlyWanted = (area: MapAreaInfo) => area.state === "waiting" && area.bytes === 0;

/** Why an area that is all here isn't in the folder the person chose. */
function whyNotThere(area: MapAreaInfo): string {
  switch (area.end) {
    case "folder":
      return "PM couldn't put it in the folder you chose.";
    case "disk":
      return "PM couldn't save it in the folder you chose. Check that the disk isn't full.";
    case "stopped":
      return "You stopped it before it was in the folder you chose.";
    default:
      return "PM closed before it was in the folder you chose.";
  }
}

/** Why a part ended before the area was whole. */
function why(area: MapAreaInfo): string {
  switch (area.end) {
    case "limit":
      return "OpenFreeMap allows 3,000 squares or about 50 MB in one download, so PM stopped there.";
    case "stopped":
      return "You stopped it.";
    case "network":
      return "PM couldn't reach OpenFreeMap.";
    case "site":
      return "OpenFreeMap didn't send what PM asked for. It may have changed its map since.";
    case "disk":
      return "PM couldn't save the rest. Check that the disk isn't full.";
    default:
      return "PM closed before it was done.";
  }
}

/** How an area stands, in a line or two. */
export function areaWords(area: MapAreaInfo): string {
  const here = `${area.squares.toLocaleString("en-GB")} of ${area.of.toLocaleString("en-GB")} squares`;
  switch (area.state) {
    case "ready":
      return `${formatBytes(area.bytes)}, downloaded ${formatDateFull(area.at)}.`;
    case "downloading":
      if (isBeingPlaced(area)) return "All of it is here. PM is putting it in its place.";
      return `Downloading: ${here}, ${formatBytes(area.bytes)}.`;
    case "waiting": {
      if (isToBePlaced(area)) {
        return "All of it is here. PM puts it in its place once the download before it is done.";
      }
      const waits = "Waiting for its turn: PM downloads one area at a time.";
      return area.squares > 0
        ? `${waits} Partly here: ${here}, ${formatBytes(area.bytes)}.`
        : waits;
    }
    case "missing":
      switch (area.place) {
        case "foreign":
          return "The file where it was kept isn't the one PM made, so PM doesn't use it.";
        case "unreadable":
          return "PM can't read its file. Another program may have it open, it may be damaged, or the drive it's on isn't answering.";
        default:
          return "PM can't find it where it was kept. If that's on a drive, connect the drive.";
      }
    case "partial":
      if (isAllHere(area)) {
        return area.folder === null
          ? `All of it is here, ${formatBytes(area.bytes)}, but PM hasn't put it in its place yet.`
          : `All of it is here, in PM's own folder for now, ${formatBytes(area.bytes)}. ${whyNotThere(area)}`;
      }
      if (area.squares > 0) {
        return `Partly here: ${here}, ${formatBytes(area.bytes)}. ${why(area)}`;
      }
      return area.bytes > 0
        ? `PM can't read what is here of it, ${formatBytes(area.bytes)}. ${why(area)}`
        : `Nothing of it is here yet. ${why(area)}`;
  }
}

/** What an area that isn't whole may have left in the folder the person chose, or null when that is nothing:
 *  an area isn't encrypted, so it is said. */
function mayBeLeft({ folder, place }: MapAreaInfo): string | null {
  if (folder === null) return null;
  switch (place) {
    case "here":
      return null;
    case "foreign":
      return `There is a file by its name in ${folder} that isn't PM's. PM leaves it there.`;
    case "away":
      return `PM finds nothing of it in ${folder} now. If that's on a drive that isn't connected, what PM had begun to put there stays, and it isn't encrypted.`;
    case "unreadable":
      return `PM can't look in ${folder} now. If it had begun to put the area there, that stays there, and it isn't encrypted.`;
  }
}

/** Which folder of the person's own an area is in, or goes to: it comes in to PM's own first. */
export function folderWords(area: MapAreaInfo): string | null {
  if (area.folder === null) return null;
  if (area.state === "ready" || area.state === "missing") return `Folder: ${area.folder}`;
  const goes =
    isAllHere(area) || isBeingPlaced(area) || isToBePlaced(area)
      ? `The folder you chose: ${area.folder}.`
      : `Goes to ${area.folder} once all of it is here.`;
  return [goes, isOnlyWanted(area) ? null : mayBeLeft(area)]
    .filter((words) => words !== null)
    .join(" ");
}

/** Of an area whose file PM can't use: what deleting it leaves, and where. */
function takeOffWords({ folder, place }: MapAreaInfo): string {
  if (folder === null) {
    return place === "away"
      ? "PM can't find its file in PM's own folder, so this only takes it off the list."
      : "PM can't use its file any more. This deletes it from PM's own folder.";
  }
  switch (place) {
    case "foreign":
      return `This only takes it off the list. The file by its name in ${folder} isn't the one PM made, and stays there. If the one PM made is somewhere else, that stays too, and it isn't encrypted.`;
    case "unreadable":
      return `PM can't read its file, so this only takes it off the list. The file stays in ${folder}, and it isn't encrypted.`;
    default:
      return `PM can't find its file now, so this only takes it off the list. It was in ${folder}. If that's on a drive that isn't connected, the file stays there, and it isn't encrypted.`;
  }
}

/** What deleting an area does, asked once before it. True only of an area that stands as `area` says, so its
 *  `place` goes with the answer. */
export function deleteWords(area: MapAreaInfo): string {
  if (area.state === "missing") return takeOffWords(area);
  const again = "To have it again, you download it again.";
  if (area.state === "downloading") return `PM stops the download and deletes what came. ${again}`;
  if (isOnlyWanted(area)) return "PM won't download it.";
  if (area.folder !== null && area.state === "ready") {
    return `PM deletes its file (${formatBytes(area.bytes)}) from ${area.folder}, and nothing else there. ${again}`;
  }
  return [`This frees ${formatBytes(area.bytes)}.`, mayBeLeft(area), again]
    .filter((words) => words !== null)
    .join(" ");
}

/** What the button that goes on with an area says. It says "download" only where more is asked for. */
export function nextWords(area: MapAreaInfo): string {
  if (!isAllHere(area)) return "Download the next part";
  return area.folder === null ? "Put it in its place" : "Put it in the folder";
}
