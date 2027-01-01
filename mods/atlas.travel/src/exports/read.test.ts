// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading the files Google makes: the zip, and what is in it. Every place and day is invented.

import { describe, expect, it } from "vitest";
import { photoMoment, timeline } from "./moments";
import { readExport } from "./read";
import { makeZip, type ZipOptions } from "../../../../src/kit/lib/testZip";
import { zipEntries, zipText } from "../../../../src/kit/lib/zip";

/** 03-03-2026, 12:00 UTC. */
const NOON = 1772539200;
const photo = (north: number, east: number, at = NOON) => ({
  title: "IMG_0001.jpg",
  photoTakenTime: { timestamp: String(at), formatted: "3 Mar 2026, 12:00:00 UTC" },
  geoData: { latitude: north, longitude: east, altitude: 0 },
});
const zip = async (
  files: Record<string, unknown>,
  options?: ZipOptions,
  name = "takeout-001.zip",
) => {
  const words = Object.entries(files).map(([n, v]) => [n, JSON.stringify(v)]);
  return new File(
    [await makeZip(Object.fromEntries(words) as Record<string, string>, options)],
    name,
  );
};
const quiet = { onProgress: () => {}, stopped: () => false };

describe("a zip", () => {
  it.each<[string, ZipOptions]>([
    ["deflated", {}],
    ["stored", { stored: true }],
    ["over 4 GB", { wide: true }],
  ])("gives the files that are wanted, %s", async (_, options) => {
    const file = await zip(
      { "a/one.json": { n: 1 }, "a/two.jpg": "x", "a/three.json": { n: 3 } },
      options,
    );
    const entries = await zipEntries(file, (name) => name.endsWith(".json"));
    expect(entries.map((e) => e.name)).toEqual(["a/one.json", "a/three.json"]);
    expect(await zipText(file, entries[1], 100)).toBe('{"n":3}');
  });

  it("gives nothing longer than was asked for, whatever the zip says", async () => {
    const file = await zip({ "big.json": "a".repeat(5000) });
    const [entry] = await zipEntries(file, () => true);
    expect(await zipText(file, entry, 100)).toBeNull();
    expect(await zipText(file, { ...entry, size: 50 }, 100)).toBeNull();
  });

  it("says when it is damaged", async () => {
    const whole = await makeZip({ "a.json": "{}" });
    const half = new File([whole.slice(0, whole.length - 30)], "takeout.zip");
    await expect(readExport([half], quiet)).rejects.toThrow(/damaged/);
  });
});

describe("a photo's file", () => {
  it("gives its day and place", () => {
    expect(photoMoment(photo(38.71, -9.14))).toMatchObject({
      day: "2026-03-03",
      at: [-9.14, 38.71],
    });
  });

  it("gives the day it was there, not in Greenwich", () => {
    // 22:00 UTC is the next morning in Tokyo.
    expect(photoMoment(photo(35.68, 139.77, NOON + 36000))?.day).toBe("2026-03-04");
  });

  it("takes the camera's place where Google has none, and nothing for no place", () => {
    const raw = { ...photo(0, 0), geoDataExif: { latitude: 38.71, longitude: -9.14 } };
    expect(photoMoment(raw)?.at).toEqual([-9.14, 38.71]);
    expect(photoMoment(photo(0, 0))).toBeNull();
    expect(photoMoment({ title: "Album" })).toBeNull();
    expect(photoMoment({ ...photo(1, 1), photoTakenTime: { timestamp: "1e30" } })).toBeNull();
  });
});

describe("a Timeline file", () => {
  const visit = (from: string, to: string, place: unknown) => ({
    startTime: from,
    endTime: to,
    visit: { topCandidate: { placeLocation: place } },
  });
  const flight = (from: unknown, to: unknown) => ({
    startTime: "2026-03-03T07:45:00.000+00:00",
    endTime: "2026-03-03T10:30:00.000+00:00",
    activity: { start: from, end: to, topCandidate: { type: "FLYING" } },
  });

  it("from Android gives each day of a stay, and the flights", () => {
    const found = timeline({
      semanticSegments: [
        flight({ latLng: "51.4700°, -0.4543°" }, { latLng: "38.7742°, -9.1342°" }),
        visit("2026-03-03T22:00:00.000+00:00", "2026-03-05T09:00:00.000+00:00", {
          latLng: "38.7100°, -9.1400°",
        }),
        { startTime: "2026-03-03T07:45:00.000+00:00", timelinePath: [] },
      ],
    });
    expect(found?.moments.map((m) => m.day)).toEqual(["2026-03-03", "2026-03-04", "2026-03-05"]);
    expect(found?.flights).toEqual([
      { day: "2026-03-03", time: "07:45", from: [-0.4543, 51.47], to: [-9.1342, 38.7742] },
    ]);
  });

  it("from an iPhone is a list", () => {
    const found = timeline([
      visit("2026-03-03T10:00:00.000+01:00", "2026-03-03T11:00:00.000+01:00", "geo:38.71,-9.14"),
    ]);
    expect(found?.moments).toHaveLength(1);
    expect(found?.moments[0].at).toEqual([-9.14, 38.71]);
  });

  it("from an older Takeout has other names, and times in UTC", () => {
    const found = timeline({
      timelineObjects: [
        {
          placeVisit: {
            location: { latitudeE7: 356800000, longitudeE7: 1397700000 },
            duration: {
              startTimestamp: "2019-03-03T22:00:00Z",
              endTimestamp: "2019-03-03T23:00:00Z",
            },
          },
        },
      ],
    });
    expect(found?.moments.map((m) => m.day)).toEqual(["2019-03-04"]);
  });

  it("is none when it is something else", () => {
    expect(timeline({ hello: 1 })).toBeNull();
    expect(timeline([1, 2])).toBeNull();
    expect(timeline("x")).toBeNull();
  });
});

describe("an export", () => {
  it("is all its files together, each photo once", async () => {
    const one = await zip({
      "Takeout/Google Photos/Photos from 2026/IMG_0001.jpg.supplemental-metadata.json": photo(
        38.71,
        -9.14,
      ),
      "Takeout/Google Photos/Lisbon/IMG_0001.jpg.supplemental-metadata.json": photo(38.71, -9.14),
      "Takeout/Google Photos/Lisbon/metadata.json": { title: "Lisbon" },
      "Takeout/Google Photos/Photos from 2026/IMG_0002.jpg.json": photo(0, 0),
    });
    const two = await zip({
      "Takeout/Google Photos/x/IMG_0003.jpg.json": photo(41.15, -8.61, NOON + 1),
    });
    const progress: string[] = [];
    const found = await readExport([one, two], {
      onProgress: (done, all) => progress.push(`${done}/${all}`),
      stopped: () => false,
    });
    expect(found?.photos).toBe(4);
    expect(found?.moments).toHaveLength(2);
    expect(progress).toEqual(["0/5", "5/5"]);
  });

  it("says what is wrong with a file it can't use", async () => {
    const file = (name: string, text: string) => new File([text], name);
    await expect(readExport([file("t.tgz", "x")], quiet)).rejects.toThrow(/\.tgz/);
    await expect(readExport([file("t.json", "{}")], quiet)).rejects.toThrow(/isn't a Timeline/);
    await expect(readExport([await zip({ "a.json": {} })], quiet)).rejects.toThrow(
      /nothing in that file/,
    );
  });

  it("says when Google Takeout made an empty Timeline", async () => {
    const empty = {
      "Takeout/Timeline/Settings.json": { hasReportedLocations: false },
      "Takeout/Timeline/Tombstones.csv": "",
    };
    await expect(readExport([await zip(empty)], quiet)).rejects.toThrow(/only your phone does/);
    const photos = { "Takeout/Google Photos/a.jpg.json": photo(38.71, -9.14) };
    const both = await readExport([await zip({ ...empty, ...photos })], quiet);
    expect(both).toMatchObject({ photos: 1, hollow: true });
    // The phone's own file beside it is all that was missing.
    expect(await readExport([await zip(photos)], quiet)).toMatchObject({ hollow: false });
  });

  it("reads only the places of a Snapchat export, never its chats", async () => {
    const places = {
      "json/location_history.json": {
        "Location History": [["2026/03/03 12:00:00 UTC", "38.71 ± 12.5, -9.14 ± 12.5"]],
      },
      "json/memories_history.json": {
        "Saved Media": [
          { Date: "2026-03-04 12:00:00 UTC", Location: "Latitude, Longitude: 48.85, 2.35" },
          { Date: "2026-03-05 12:00:00 UTC", Location: "Latitude, Longitude: 0.0, 0.0" },
        ],
      },
    };
    const progress: string[] = [];
    const all = { ...places, "json/chat_history.json": {}, "json/friends.json": {} };
    const found = await readExport([await zip(all, {}, "mydata~1.zip")], {
      onProgress: (done, of) => progress.push(`${done}/${of}`),
      stopped: () => false,
    });
    expect(progress).toEqual(["0/2", "2/2"]);
    expect(found?.photos).toBe(2);
    expect(found?.moments.map((m) => m.day).sort()).toEqual(["2026-03-03", "2026-03-04"]);
    // The file by itself, without its zip.
    const alone = new File(
      [JSON.stringify(places["json/location_history.json"])],
      "location_history.json",
    );
    expect((await readExport([alone], quiet))?.moments).toHaveLength(1);
    const empty = { "json/location_history.json": { "Location History": [] } };
    await expect(readExport([await zip(empty)], quiet)).rejects.toThrow(
      /no places in that Snapchat/,
    );
  });

  it("stops when it is told to", async () => {
    const file = await zip({ "a.json": photo(1, 1) });
    expect(await readExport([file], { ...quiet, stopped: () => true })).toBeNull();
  });
});
