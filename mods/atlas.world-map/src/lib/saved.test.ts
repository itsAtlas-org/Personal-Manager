// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { makeZip } from "../../../../src/kit/lib/testZip";
import {
  SavedError,
  fromStored,
  linkPlace,
  listsOf,
  readList,
  readSaved,
  readStarred,
  squareMiddle,
  toStored,
  withFound,
  type SavedPlace,
} from "./saved";

/** How far apart two places are, in kilometres, near enough. */
const apart = (a: { lat: number; lon: number }, [lat, lon]: readonly [number, number]): number =>
  111.2 * Math.hypot(a.lat - lat, (a.lon - lon) * Math.cos((lat * Math.PI) / 180));

const place = (over: Partial<SavedPlace> = {}): SavedPlace => ({
  ...{ name: "Harbour Bakery", list: "", lat: 55.1, lon: 9.2, isExact: true },
  ...over,
});

describe("a square of the S2 grid", () => {
  // The ids that Google Maps' own links have for sights whose places anybody can look up.
  it.each([
    ["47e66e2964e34e2d", [48.8584, 2.2945]],
    ["89c25090129c363d", [40.6892, -74.0445]],
    ["487604c38c8cd1d9", [51.5007, -0.1246]],
    ["132f61b6532013ad", [41.8902, 12.4922]],
    ["6b12ae665e892fdd", [-33.8568, 151.2153]],
    ["808fba02425dad8f", [37.422, -122.0841]],
  ] as const)("%s is in the neighbourhood of its sight", (id, where) => {
    const middle = squareMiddle(id);
    expect(middle && apart(middle, where)).toBeLessThan(3);
  });

  it("can be a sixth of the globe, and is nothing where the digits are no square", () => {
    // The third of the six is round the north pole.
    expect(squareMiddle("5000000000000000")?.lat).toBeCloseTo(90, 5);
    expect(squareMiddle("3000000000000000")).toEqual({ lat: 0, lon: 90 });
    expect(squareMiddle("0")).toBeNull();
    expect(squareMiddle("f000000000000001")).toBeNull();
    expect(squareMiddle("0000000000000002")).toBeNull();
  });
});

describe("a link to Google Maps", () => {
  it.each([
    ["https://www.google.com/maps/search/55.1,9.2", [55.1, 9.2, true]],
    ["https://www.google.com/maps/search/-33.5,+151.25?hl=en", [-33.5, 151.25, true]],
    ["https://maps.google.com/?q=55.1,9.2", [55.1, 9.2, true]],
    ["https://www.google.de/maps/search/?api=1&query=55.1%2C9.2", [55.1, 9.2, true]],
    [
      "https://www.google.com/maps/place/X/@55,9,17z/data=!4m2!3m1!1s0x1:0x2!3d55.1!4d9.2",
      [55.1, 9.2, true],
    ],
    ["https://www.google.com/maps/place/X/@55.1,9.2,17z", [55.1, 9.2, false]],
  ] as const)("%s", (link, [lat, lon, isExact]) => {
    expect(linkPlace(link)).toEqual({ lat, lon, isExact });
  });

  it("with only the place's id is about there", () => {
    const at = linkPlace(
      "https://www.google.com/maps/place/Eiffel+Tower/data=!4m2!3m1!1s0x47e66e2964e34e2d:0x8ddca9ee380ef7e0",
    );
    expect(at?.isExact).toBe(false);
    expect(at && apart(at, [48.8584, 2.2945])).toBeLessThan(3);
  });

  it("without a place in it, or with one that can't be, is nowhere", () => {
    for (const link of [
      "https://www.google.com/maps/place/Some+Cafe/data=!4m2!3m1!1s0x0:0x8ddca9ee380ef7e0",
      "https://maps.google.com/?cid=10222232094831998944",
      "https://www.google.com/maps/search/0,0",
      "https://www.google.com/maps/search/95,9",
      "https://www.google.com/maps/place/100%",
    ]) {
      expect(linkPlace(link)).toBeNull();
    }
  });
});

const ID = "0x47e66e2964e34e2d:0x8ddca9ee380ef7e0";

describe("a list's table", () => {
  it("is read by its links, whatever its columns are called and whatever stands over them", () => {
    const table = [
      "Orte für den Sommer",
      "",
      "Titel,Notiz,URL,Tags,Kommentar",
      `"Turm, der hohe",https://example.org,https://www.google.com/maps/place/T/data=!3m1!1s${ID},,`,
      "Ufer,,https://www.google.com/maps/search/55.1,,",
      'Bank am See,"Zwei\nZeilen","https://www.google.com/maps/search/55.1,9.2",,',
      ",,,,",
    ].join("\r\n");
    const found = readList(`\uFEFF${table}`, "Sommer");
    expect(found?.places.map(({ name, list, isExact }) => [name, list, isExact])).toEqual([
      ["Turm, der hohe", "Sommer", false],
      ["Bank am See", "Sommer", true],
    ]);
    expect(found?.unplaced).toBe(1);
  });

  it("of something else is not one", () => {
    expect(readList("Title,Link\nNews,https://example.org/maps/", "News")).toBeNull();
    expect(readList("", "Empty")).toBeNull();
  });
});

const starred = (properties: object, coordinates: unknown = [9.2, 55.1]) => ({
  type: "FeatureCollection",
  features: [{ type: "Feature", geometry: { type: "Point", coordinates }, properties }],
});
const LINK = "http://maps.google.com/?cid=1";

describe("the starred places", () => {
  it("are read as Google writes them now, and as it did before", () => {
    const now = { google_maps_url: LINK, location: { name: "Harbour Bakery", address: "Quay 1" } };
    const before = {
      Title: "Harbour Bakery",
      "Google Maps URL": LINK,
      Location: { Address: "Quay 1" },
    };
    for (const one of [now, before]) {
      expect(readStarred(starred(one))).toEqual({ places: [place()], unplaced: 0 });
    }
  });

  it("without a position go by their link, and are counted when that has none", () => {
    const link = `https://www.google.com/maps/place/T/data=!1s${ID}`;
    const [tower] = readStarred(starred({ google_maps_url: link }, [0, 0]))?.places ?? [];
    expect(tower).toMatchObject({ name: "", isExact: false });
    expect(readStarred(starred({ google_maps_url: LINK }, [0, 0]))).toEqual({
      places: [],
      unplaced: 1,
    });
  });

  it("are not the reviews, nor the labelled places, nor anything else", () => {
    const review = { google_maps_url: LINK, five_star_rating_published: 4, location: {} };
    for (const other of [starred(review), starred({ name: "Home", address: "x" }), {}, [], null]) {
      expect(readStarred(other)).toBeNull();
    }
    expect(readStarred({ features: [null, { properties: 1 }] })).toBeNull();
  });
});

describe("the files a person chose", () => {
  const zip = async (files: Record<string, string>) =>
    new File([await makeZip(files)], "takeout.zip");
  const csv = 'Title,Note,URL\nBank,,"https://www.google.com/maps/search/55.1,9.2"\n';

  it("can be the whole export: what isn't a list of places is passed over", async () => {
    const found = await readSaved([
      await zip({
        "Takeout/Saved/Want to go.csv": csv,
        "Takeout/Maps (your places)/Saved Places.json": JSON.stringify(
          starred({ google_maps_url: LINK, location: { name: "Harbour Bakery" } }),
        ),
        "Takeout/Photos/IMG_1.jpg.json": JSON.stringify(starred({ google_maps_url: LINK })),
        "Takeout/Other/broken.json": "{",
        "Takeout/archive_browser.html": "<html>",
      }),
    ]);
    expect(found.places.map(({ name, list }) => [name, list])).toEqual([
      ["Bank", "Want to go"],
      ["Harbour Bakery", ""],
    ]);
  });

  it("can be single files out of it", async () => {
    const file = new File([csv], "Lakes.csv");
    expect((await readSaved([file])).places[0].list).toBe("Lakes");
  });

  it("say what is wrong with them, in words", async () => {
    const whole = await makeZip({ "Saved/A.csv": csv });
    const tries: [File, RegExp][] = [
      [new File([whole.slice(0, whole.length - 30)], "t.zip"), /damaged/],
      [await zip({ "Takeout/a.json": "{}" }), /no saved places/],
      [new File(["x"], "takeout.tgz"), /\.tgz/],
    ];
    for (const [file, words] of tries) {
      const error = await readSaved([file]).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SavedError);
      expect((error as Error).message).toMatch(words);
    }
  });
});

describe("bringing in once more", () => {
  it("takes the place of the lists that are in the files, and keeps the others", () => {
    const before = [place(), place({ name: "Old", list: "Lakes" }), place({ list: "Food" })];
    const found = [place({ name: "New", list: "Lakes" }), place({ name: "New", list: "Lakes" })];
    const now = withFound(before, found);
    expect(now.map(({ name, list }) => [name, list])).toEqual([
      ["Harbour Bakery", ""],
      ["Harbour Bakery", "Food"],
      ["New", "Lakes"],
    ]);
    expect(listsOf(now)).toEqual(["", "Food", "Lakes"]);
  });
});

describe("how they are kept", () => {
  it("they come back as they were, to a metre", () => {
    const places = [place({ lat: 55.1234567 }), place({ list: "Lakes", isExact: false })];
    const back = fromStored(JSON.parse(JSON.stringify(toStored(places))));
    expect(back).toEqual([place({ lat: 55.12346 }), places[1]]);
  });

  it("what isn't theirs is nothing", () => {
    for (const raw of [null, 1, [], {}, { lists: [], places: 1 }])
      expect(fromStored(raw)).toEqual([]);
    const places = [null, ["a", 0, 55, 9, 1], ["b", 7, 55, 9, 1], ["c", 0, 95, 9, 1], ["d", 0]];
    expect(fromStored({ v: 1, lists: [""], places }).map(({ name }) => name)).toEqual(["a"]);
  });

  it("as many as there may be fit in one call to PM", () => {
    const many = Array.from({ length: 4000 }, (_, n) =>
      place({
        name: `${"x".repeat(55)}${n}`,
        list: `List ${n % 40}`,
        lat: 55.12345,
        lon: -120.12345,
      }),
    );
    expect(JSON.stringify(toStored(many)).length).toBeLessThan(700_000);
  });
});
