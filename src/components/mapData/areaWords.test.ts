// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words about an area of the map: where it is, what it comes to, how it stands and what deleting it
// does.

import { describe, expect, it } from "vitest";

import type { MapAreaEnd, MapAreaInfo } from "../../lib/types";
import { areaPlace, areaWords, deleteWords, folderWords, nextWords, sizeWords } from "./areaWords";

const MB = 1024 * 1024;
const area: MapAreaInfo = {
  id: "a1",
  name: "Amsterdam",
  bounds: [4.5, 52.2, 5.1, 52.4],
  maxZoom: 14,
  state: "ready",
  place: "here",
  bytes: 48 * MB,
  squares: 666,
  of: 666,
  end: "ready",
  at: new Date(2026, 11, 19, 10).toISOString(),
  folder: null,
};
const partly = (end: MapAreaEnd, more: Partial<MapAreaInfo> = {}): MapAreaInfo => ({
  ...area,
  state: "partial",
  end,
  squares: 1234,
  of: 3000,
  ...more,
});

describe("where an area is", () => {
  it("is its size and its middle, on every side of the world", () => {
    expect(areaPlace(area.bounds)).toBe("About 41 by 22 km, around 52.30° N, 4.80° E.");
    expect(areaPlace([-58.5, -34.7, -58.4, -34.6])).toBe(
      "About 9.1 by 11 km, around 34.65° S, 58.45° W.",
    );
    // Over the 180th meridian: Taveuni, and not the rest of the world.
    expect(areaPlace([179.8, -17, -179.8, -16.6])).toBe(
      "About 43 by 44 km, around 16.80° S, 180.00° E.",
    );
    expect(areaPlace([179, -17, -178, -16])).toContain("around 16.50° S, 179.50° W.");
  });
});

describe("what a download comes to", () => {
  it("is a size, the parts it takes and why, or that it is too much", () => {
    const size = { maxZoom: 14 as const, squares: 666, bytes: 40 * MB, parts: 1, tooLarge: false };
    expect(sizeWords(size)).toBe("About 40 MB.");
    expect(sizeWords({ ...size, bytes: 100 * MB, parts: 3 })).toBe(
      "About 100 MB, in about 3 parts: PM stops a little under OpenFreeMap's 50 MB for one download, so each part is another press.",
    );
    expect(sizeWords({ ...size, tooLarge: true })).toBe("Too large for one download.");
  });
});

describe("how an area stands", () => {
  it("says what is here and when it came", () => {
    expect(areaWords(area)).toBe("48 MB, downloaded 19-12-2026.");
    expect(areaWords({ ...area, state: "downloading", squares: 1200, of: 3000, end: null })).toBe(
      "Downloading: 1,200 of 3,000 squares, 48 MB.",
    );
    // One that waits its turn, new or with some of it here.
    const waits = { ...area, state: "waiting", end: null, squares: 0, bytes: 0 } as const;
    expect(areaWords(waits)).toBe("Waiting for its turn: PM downloads one area at a time.");
    expect(areaWords({ ...waits, squares: 1200, of: 3000, bytes: 48 * MB })).toBe(
      "Waiting for its turn: PM downloads one area at a time. Partly here: 1,200 of 3,000 squares, 48 MB.",
    );
    expect(deleteWords(waits)).toBe("PM won't download it.");
    expect(deleteWords({ ...waits, bytes: 48 * MB })).toContain("This frees 48 MB.");
    // Nothing was put on a drive that isn't there yet.
    expect(folderWords({ ...waits, place: "away", folder: "/media/maps" })).not.toContain("begun");
    // All of it is here, and only its folder is still to come.
    const placed = { ...area, state: "waiting", end: null, folder: "/media/maps" } as const;
    expect(areaWords(placed)).toBe(
      "All of it is here. PM puts it in its place once the download before it is done.",
    );
    expect(folderWords(placed)).toBe("The folder you chose: /media/maps.");
    // A copy to another disk can take a while, and is no download.
    const placing = { ...area, state: "downloading", end: null, folder: "/media/maps" } as const;
    expect(areaWords(placing)).toBe("All of it is here. PM is putting it in its place.");
    expect(folderWords(placing)).toBe("The folder you chose: /media/maps.");
    const missing = { ...area, state: "missing", place: "away" } as const;
    expect(areaWords(missing)).toContain("can't find it where it was kept");
    expect(areaWords({ ...missing, place: "foreign" })).toContain("isn't the one PM made");
    expect(areaWords({ ...missing, place: "unreadable" })).toContain("PM can't read its file.");
  });

  it.each([
    ["limit", "OpenFreeMap allows 3,000 squares or about 50 MB in one download"],
    ["stopped", "You stopped it."],
    ["network", "PM couldn't reach OpenFreeMap."],
    ["site", "OpenFreeMap didn't send what PM asked for."],
    ["disk", "Check that the disk isn't full."],
    ["closed", "PM closed before it was done."],
  ] as const)("says plainly why a part ended: %s", (end, why) => {
    const said = areaWords(partly(end));
    expect(said).toContain("Partly here: 1,234 of 3,000 squares, 48 MB.");
    expect(said).toContain(why);
    expect(areaWords(partly(end, { squares: 0, bytes: 0 }))).toContain(
      "Nothing of it is here yet.",
    );
    // There is something, and PM can't count it.
    expect(areaWords(partly(end, { squares: 0 }))).toContain("PM can't read what is here of it");
    expect(nextWords(partly(end))).toBe("Download the next part");
  });

  it.each([
    ["folder", "PM couldn't put it in the folder you chose."],
    ["disk", "Check that the disk isn't full."],
    ["stopped", "You stopped it before it was in the folder you chose."],
    ["closed", "PM closed before it was in the folder you chose."],
  ] as const)("says that all of it is here when only its folder is left to do: %s", (end, why) => {
    const whole = partly(end, { squares: 3000, folder: "/media/maps" });
    const said = areaWords(whole);
    expect(said).toContain("All of it is here, in PM's own folder for now, 48 MB.");
    expect(said).toContain(why);
    expect(said).not.toContain("Partly");
    expect(nextWords(whole)).toBe("Put it in the folder");
    expect(folderWords(whole)).toBe("The folder you chose: /media/maps.");
    // In PM's own folder nobody chose one.
    const own = partly(end, { squares: 3000 });
    expect(areaWords(own)).toBe("All of it is here, 48 MB, but PM hasn't put it in its place yet.");
    expect(nextWords(own)).toBe("Put it in its place");
  });

  it("says what can be in the folder without PM seeing it, and that it isn't encrypted", () => {
    const partial = partly("closed", { folder: "/media/maps" });
    for (const [place, words] of [
      ["unreadable", "PM can't look in /media/maps now."],
      // It looked, and there was nothing.
      [
        "away",
        "PM finds nothing of it in /media/maps now. If that's on a drive that isn't connected",
      ],
    ] as const) {
      for (const said of [folderWords({ ...partial, place }), deleteWords({ ...partial, place })]) {
        expect(said).toContain(words);
        expect(said).toMatch(/stays.*, and it isn't encrypted\./);
      }
    }
    expect(folderWords({ ...partial, place: "foreign" })).toContain("PM leaves it there.");
  });

  it("names the folder of an area kept elsewhere, and says when it isn't there yet", () => {
    expect(folderWords(area)).toBeNull();
    const elsewhere = { ...area, folder: "/media/maps" };
    expect(folderWords(elsewhere)).toBe("Folder: /media/maps");
    expect(folderWords({ ...elsewhere, state: "missing" })).toBe("Folder: /media/maps");
    for (const state of ["partial", "downloading"] as const) {
      expect(folderWords({ ...elsewhere, state, squares: 60 })).toBe(
        "Goes to /media/maps once all of it is here.",
      );
    }
  });
});

describe("what deleting an area does", () => {
  it("frees its room, and is said to be no way back", () => {
    expect(deleteWords(area)).toBe("This frees 48 MB. To have it again, you download it again.");
    expect(deleteWords(partly("limit"))).toContain("This frees 48 MB.");
    expect(deleteWords({ ...area, state: "downloading" })).toContain("PM stops the download");
  });

  it("says that a file in the person's own folder goes, and nothing else there", () => {
    const said = deleteWords({ ...area, folder: "/media/maps" });
    expect(said).toContain("PM deletes its file (48 MB) from /media/maps, and nothing else there.");
    // Partly here it is in PM's own folder still, and nothing of it is in the person's.
    expect(deleteWords(partly("network", { folder: "/media/maps" }))).not.toContain("/media/maps");
  });

  it.each(["away", "foreign", "unreadable"] as const)(
    "says of one whose file stays that it does, where, and that it isn't encrypted: %s",
    (place) => {
      const said = deleteWords({ ...area, state: "missing", place, folder: "/media/maps" });
      expect(said).toContain("only takes it off the list");
      expect(said).toContain("/media/maps");
      expect(said).toMatch(/stays (there|in)/);
      expect(said).toContain("isn't encrypted");
      expect(said).not.toContain("frees");
    },
  );

  it("says of one in PM's own folder what goes", () => {
    const missing = { ...area, state: "missing" } as const;
    expect(deleteWords({ ...missing, place: "away" })).toContain("only takes it off the list");
    for (const place of ["foreign", "unreadable"] as const) {
      expect(deleteWords({ ...missing, place })).toContain("This deletes it");
    }
  });
});
