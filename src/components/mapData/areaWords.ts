// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM's "Map data" window says of an area of the map (#1269): where it is and how big, how it stands,
// and why a part ended. Pure. The limits named here are OpenFreeMap's terms, which Rust keeps to
// (`map_data/download.rs`).

import { formatBytes, formatDateFull, formatNumber } from "../../lib/format";
import type { MapAreaBounds, MapAreaInfo, MapAreaSize } from "../../lib/types";
import { say } from "../../kit/lib/words";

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
  return say("About {wide} by {high} km, around {lat}, {lon}.", {
    wide: km(wide),
    high: km(high),
    lat: at(lat, "NS"),
    lon: at(lon, "EW"),
  });
}

/** How much a download comes to. */
export function sizeWords({ bytes, parts, tooLarge }: MapAreaSize): string {
  if (tooLarge) return say("Too large for one download.");
  const about = say("About {bytes}", { bytes: formatBytes(bytes) });
  return parts > 1
    ? say(
        "{about}, in about {parts} parts: PM stops a little under OpenFreeMap's 50 MB for one download, so each part is another press.",
        { about, parts },
      )
    : `${about}.`;
}

/** Said wherever the areas are listed or go, when PM couldn't read all of a list of them. Rust says the same
 *  in "Remove PM data" (`wipe.rs`). */
export const LIST_UNREAD = say(
  "PM couldn't read all of its list of the areas you downloaded, so files that end in \".mbtiles\" may still be in folders you chose. They aren't encrypted.",
);

/** Said of the areas wherever they are listed: what one is, and what it needs the internet for. */
export const AREA_IS = say(
  "An area is the map itself, of one place. Once it's here you can look at it without the internet, as close as you chose.",
);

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
      return say("PM couldn't put it in the folder you chose.");
    case "disk":
      return say("PM couldn't save it in the folder you chose. Check that the disk isn't full.");
    case "stopped":
      return say("You stopped it before it was in the folder you chose.");
    default:
      return say("PM closed before it was in the folder you chose.");
  }
}

/** Why a part ended before the area was whole. */
function why(area: MapAreaInfo): string {
  switch (area.end) {
    case "limit":
      return say(
        "OpenFreeMap allows 3,000 squares or about 50 MB in one download, so PM stopped there.",
      );
    case "stopped":
      return say("You stopped it.");
    case "network":
      return say("PM couldn't reach OpenFreeMap.");
    case "site":
      return say("OpenFreeMap didn't send what PM asked for. It may have changed its map since.");
    case "disk":
      return say("PM couldn't save the rest. Check that the disk isn't full.");
    default:
      return say("PM closed before it was done.");
  }
}

/** How an area stands, in a line or two. */
export function areaWords(area: MapAreaInfo): string {
  const here = say("{squares} of {of} squares", {
    squares: formatNumber(area.squares),
    of: formatNumber(area.of),
  });
  switch (area.state) {
    case "ready":
      return say("{bytes}, downloaded {at}.", {
        bytes: formatBytes(area.bytes),
        at: formatDateFull(area.at),
      });
    case "downloading":
      if (isBeingPlaced(area)) return say("All of it is here. PM is putting it in its place.");
      return say("Downloading: {here}, {bytes}.", { here, bytes: formatBytes(area.bytes) });
    case "waiting": {
      if (isToBePlaced(area)) {
        return say(
          "All of it is here. PM puts it in its place once the download before it is done.",
        );
      }
      const waits = say("Waiting for its turn: PM downloads one area at a time.");
      return area.squares > 0
        ? say("{waits} Partly here: {here}, {bytes}.", {
            waits,
            here,
            bytes: formatBytes(area.bytes),
          })
        : waits;
    }
    case "missing":
      switch (area.place) {
        case "foreign":
          return say("The file where it was kept isn't the one PM made, so PM doesn't use it.");
        case "unreadable":
          return say(
            "PM can't read its file. Another program may have it open, it may be damaged, or the drive it's on isn't answering.",
          );
        default:
          return say(
            "PM can't find it where it was kept. If that's on a drive, connect the drive.",
          );
      }
    case "partial":
      if (isAllHere(area)) {
        return area.folder === null
          ? say("All of it is here, {bytes}, but PM hasn't put it in its place yet.", {
              bytes: formatBytes(area.bytes),
            })
          : say("All of it is here, in PM's own folder for now, {bytes}. {area}", {
              bytes: formatBytes(area.bytes),
              area: whyNotThere(area),
            });
      }
      if (area.squares > 0) {
        return say("Partly here: {here}, {bytes}. {area}", {
          here,
          bytes: formatBytes(area.bytes),
          area: why(area),
        });
      }
      return area.bytes > 0
        ? say("PM can't read what is here of it, {bytes}. {area}", {
            bytes: formatBytes(area.bytes),
            area: why(area),
          })
        : say("Nothing of it is here yet. {area}", { area: why(area) });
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
      return say("There is a file by its name in {folder} that isn't PM's. PM leaves it there.", {
        folder,
      });
    case "away":
      return say(
        "PM finds nothing of it in {folder} now. If that's on a drive that isn't connected, what PM had begun to put there stays, and it isn't encrypted.",
        { folder },
      );
    case "unreadable":
      return say(
        "PM can't look in {folder} now. If it had begun to put the area there, that stays there, and it isn't encrypted.",
        { folder },
      );
  }
}

/** Which folder of the person's own an area is in, or goes to: it comes in to PM's own first. */
export function folderWords(area: MapAreaInfo): string | null {
  if (area.folder === null) return null;
  if (area.state === "ready" || area.state === "missing")
    return say("Folder: {folder}", { folder: area.folder });
  const goes =
    isAllHere(area) || isBeingPlaced(area) || isToBePlaced(area)
      ? say("The folder you chose: {folder}.", { folder: area.folder })
      : say("Goes to {folder} once all of it is here.", { folder: area.folder });
  return [goes, isOnlyWanted(area) ? null : mayBeLeft(area)]
    .filter((words) => words !== null)
    .join(" ");
}

/** Of an area whose file PM can't use: what deleting it leaves, and where. */
function takeOffWords({ folder, place }: MapAreaInfo): string {
  if (folder === null) {
    return place === "away"
      ? say("PM can't find its file in PM's own folder, so this only takes it off the list.")
      : say("PM can't use its file any more. This deletes it from PM's own folder.");
  }
  switch (place) {
    case "foreign":
      return say(
        "This only takes it off the list. The file by its name in {folder} isn't the one PM made, and stays there. If the one PM made is somewhere else, that stays too, and it isn't encrypted.",
        { folder },
      );
    case "unreadable":
      return say(
        "PM can't read its file, so this only takes it off the list. The file stays in {folder}, and it isn't encrypted.",
        { folder },
      );
    default:
      return say(
        "PM can't find its file now, so this only takes it off the list. It was in {folder}. If that's on a drive that isn't connected, the file stays there, and it isn't encrypted.",
        { folder },
      );
  }
}

/** What deleting an area does, asked once before it. True only of an area that stands as `area` says, so its
 *  `place` goes with the answer. */
export function deleteWords(area: MapAreaInfo): string {
  if (area.state === "missing") return takeOffWords(area);
  const again = say("To have it again, you download it again.");
  if (area.state === "downloading")
    return say("PM stops the download and deletes what came. {again}", { again });
  if (isOnlyWanted(area)) return say("PM won't download it.");
  if (area.folder !== null && area.state === "ready") {
    return say("PM deletes its file ({bytes}) from {folder}, and nothing else there. {again}", {
      bytes: formatBytes(area.bytes),
      folder: area.folder,
      again,
    });
  }
  return [say("This frees {bytes}.", { bytes: formatBytes(area.bytes) }), mayBeLeft(area), again]
    .filter((words) => words !== null)
    .join(" ");
}

/** What the button that goes on with an area says. It says "download" only where more is asked for. */
export function nextWords(area: MapAreaInfo): string {
  if (!isAllHere(area)) return say("Download the next part");
  return area.folder === null ? say("Put it in its place") : say("Put it in the folder");
}
