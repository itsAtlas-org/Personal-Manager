// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The phone rules of the editor against the real library (min metadata): what a number becomes as it
// is typed and on Save, which country a "+" names, the shared +1 and +7, and that nothing it can't
// read is ever changed. Invented numbers only (the UK's Ofcom drama range, the US 555-01xx range).

import { beforeAll, describe, expect, it } from "vitest";
import {
  callingCode,
  countryOptions,
  filterCountries,
  loadPhoneLib,
  savedPhone,
  shownCountry,
  typePhone,
  zoneCountry,
  type PhoneLib,
} from "./phoneNumber";

let lib: PhoneLib;
beforeAll(async () => {
  lib = await loadPhoneLib();
});

describe("the default country", () => {
  it("is the country of the time zone, and none when the zone is unknown", () => {
    expect(zoneCountry("Europe/London")).toBe("GB");
    expect(zoneCountry("America/New_York")).toBe("US");
    expect(zoneCountry("Europe/Lisbon")).toBe("PT");
    expect(zoneCountry("Mars/Olympus")).toBeNull();
    expect(zoneCountry(null)).toBeNull();
    expect(zoneCountry(undefined)).toBeNull();
  });
});

describe("the list of countries", () => {
  it("names each country and carries its calling code", () => {
    const all = countryOptions(lib);
    const gb = all.find((o) => o.iso === "GB");
    expect(gb).toMatchObject({ name: "United Kingdom", code: "44" });
    expect(all.length).toBeGreaterThan(200);
    // By name, so the list reads in order.
    const names = all.map((o) => o.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
  });

  it("lists every country sharing +1 and +7 apart, never a bare code", () => {
    const all = countryOptions(lib);
    const plusOne = all.filter((o) => o.code === "1").map((o) => o.iso);
    expect(plusOne).toEqual(expect.arrayContaining(["US", "CA", "JM"]));
    expect(all.filter((o) => o.code === "7").map((o) => o.iso)).toEqual(
      expect.arrayContaining(["RU", "KZ"]),
    );
  });

  it("filters by name, ISO code or calling code, every word of the query", () => {
    const all = countryOptions(lib);
    const isos = (q: string) => filterCountries(all, q).map((o) => o.iso);
    expect(isos("united king")).toEqual(["GB"]);
    expect(isos("+351")).toEqual(["PT"]);
    expect(isos("351")).toContain("PT");
    expect(isos("pt")).toContain("PT");
    expect(isos("jamaica +1")).toEqual(["JM"]);
    expect(isos("zzzz")).toEqual([]);
    expect(isos("  ")).toHaveLength(all.length);
  });
});

describe("typing", () => {
  const typed = (text: string, country: string | null, format = true) =>
    typePhone(lib, text, country, format);

  it("lays a national number out the way its country writes it", () => {
    expect(typed("02079460000", "GB")).toEqual({ value: "020 7946 0000", country: "GB" });
    expect(typed("2125550100", "US")).toEqual({ value: "(212) 555-0100", country: "US" });
    // Italy keeps its leading 0.
    expect(typed("0612345678", "IT").value).toBe("06 1234 5678");
    expect(typed("912345678", "PT").value).toBe("912 345 678");
    expect(typed("030123456", "DE").value).toBe("030 123456");
  });

  it("leaves the text alone when it is not laid out (a deletion, or an edit in the middle)", () => {
    expect(typed("020 79460", "GB", false)).toEqual({ value: "020 79460", country: "GB" });
  });

  it("assumes nothing when there is no country and no +", () => {
    expect(typed("020 7946 0000", null)).toEqual({ value: "020 7946 0000", country: null });
  });

  it("switches the country to the one a + names", () => {
    expect(typed("+351912345678", "GB")).toEqual({ value: "+351 912 345 678", country: "PT" });
    expect(typed("+39 06 1234 5678", null).country).toBe("IT");
    // Typed with no country at all, the + still says which.
    expect(typed("+351 9", null).country).toBe("PT");
  });

  it("settles +1 and +7 by the digits, and by the country already shown while they can't", () => {
    expect(typed("+1 212 555 0100", "GB").country).toBe("US");
    expect(typed("+7 912 345 67 89", null).country).toBe("RU");
    expect(typed("+7 701 234 5678", null).country).toBe("KZ");
    // Too few digits to tell Canada from the States: the one already shown stays.
    expect(typed("+1", "CA").country).toBe("CA");
    expect(typed("+1", "GB").country).toBe("US");
    expect(typed("+44", "GB").country).toBe("GB");
    expect(typed("+44", "JE").country).toBe("JE");
  });

  it("keeps the country the row had while a + is too short to name one", () => {
    expect(typed("+3", "GB")).toEqual({ value: "+3", country: "GB" });
    expect(typed("+35", "GB").country).toBe("GB");
    // The person thinks better of it and clears the box to type the number the national way.
    expect(typed("", "GB", false).country).toBe("GB");
    expect(typed("020 7946 0000", "GB").value).toBe("020 7946 0000");
  });

  it("keeps an extension typed after the number", () => {
    expect(typed("02079460000 ext. 12", "GB").value).toBe("020 7946 0000 ext. 12");
    expect(typed("020 7946 0000 ext", "GB").value).toBe("020 7946 0000 ext");
    expect(typed("020 7946 0000 x12", "GB").value).toBe("020 7946 0000 x12");
  });

  it("leaves short codes, service numbers and anything with letters as typed", () => {
    expect(typed("999", "GB").value).toBe("999");
    expect(typed("*123", "GB").value).toBe("*123");
    expect(typed("#123", "GB").value).toBe("#123");
    expect(typed("1-800-FLOWERS", "US").value).toBe("1-800-FLOWERS");
    expect(typed("", "GB").value).toBe("");
  });
});

describe("the country shown", () => {
  it("is the one picked for a number with no +", () => {
    expect(shownCountry(lib, "020 7946 0000", "GB")).toBe("GB");
    expect(shownCountry(lib, "020 7946 0000", null)).toBeNull();
  });

  it("is the one a + names, unless the person picked another that shares its calling code", () => {
    expect(shownCountry(lib, "+44 20 7946 0000", null)).toBe("GB");
    expect(shownCountry(lib, "+351 912 345 678", "GB")).toBe("PT");
    expect(shownCountry(lib, "+44 20 7946 0000", "JE")).toBe("JE");
  });

  it("knows the calling code of a country", () => {
    expect(callingCode(lib, "GB")).toBe("44");
    expect(callingCode(lib, "PT")).toBe("351");
    expect(callingCode(lib, "ZZ")).toBeNull();
  });
});

describe("what is saved", () => {
  const saved = (text: string, country: string | null) => savedPhone(lib, text, country);

  it("is the international form of a number typed the national way", () => {
    expect(saved("020 7946 0000", "GB")).toBe("+44 20 7946 0000");
    expect(saved("212 555 0100", "US")).toBe("+1 212 555 0100");
    expect(saved("06 1234 5678", "IT")).toBe("+39 06 1234 5678");
    expect(saved("912 345 678", "PT")).toBe("+351 912 345 678");
    expect(saved("030 123456", "DE")).toBe("+49 30 123456");
    // A mobile the min metadata can't vouch for still has its trunk zero dropped.
    expect(saved("07700 900101", "GB")).toBe("+44 7700 900101");
  });

  it("is the same number again when it is already international, and tidies a (0)", () => {
    expect(saved("+44 20 7946 0000", "GB")).toBe("+44 20 7946 0000");
    expect(saved("+44 (0)20 7946 0000", "GB")).toBe("+44 20 7946 0000");
    expect(saved("+351912345678", null)).toBe("+351 912 345 678");
    expect(saved("0044 20 7946 0000", "GB")).toBe("+44 20 7946 0000");
  });

  it("keeps an extension as ' ext. N'", () => {
    expect(saved("020 7946 0000 ext. 12", "GB")).toBe("+44 20 7946 0000 ext. 12");
    expect(saved("020 7946 0000 x12", "GB")).toBe("+44 20 7946 0000 ext. 12");
    expect(saved("+44 20 7946 0000 #12", null)).toBe("+44 20 7946 0000 ext. 12");
  });

  it("saves short codes, service numbers and letters exactly as typed", () => {
    expect(saved("999", "GB")).toBe("999");
    expect(saved("112", "GB")).toBe("112");
    expect(saved("*123", "GB")).toBe("*123");
    expect(saved("1-800-FLOWERS", "US")).toBe("1-800-FLOWERS");
    expect(saved("abc", "GB")).toBe("abc");
    // A length no plan allows isn't rewritten into a wrong-looking international number.
    expect(saved("0800 123", "GB")).toBe("0800 123");
  });

  it("saves a number with no country, and no +, as typed", () => {
    expect(saved("020 7946 0000", null)).toBe("020 7946 0000");
    expect(saved("  020 7946 0000 ", null)).toBe("  020 7946 0000 ");
  });
});
