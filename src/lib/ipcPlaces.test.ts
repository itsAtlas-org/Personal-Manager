// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The address search's wrappers name the right commands and send exactly their arguments.

import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invokeMock(cmd, args),
  Channel: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const { composeAddress, getPlaceSearch, pinAddress, searchPlaces, setPlaceLookup, setPlaceSearch } =
  await import("./ipc");

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
});

describe("the address search's wrappers", () => {
  it("search with the text and the language, and nothing else", async () => {
    await searchPlaces("10 Downing Street", "en-GB");
    expect(invokeMock).toHaveBeenCalledWith("search_places", {
      text: "10 Downing Street",
      lang: "en-GB",
    });
    await searchPlaces("x", null);
    expect(invokeMock).toHaveBeenLastCalledWith("search_places", { text: "x", lang: null });
  });

  it("compose from the parts", async () => {
    await composeAddress({ street: "1 Example Road", extended: "Flat 2" });
    expect(invokeMock).toHaveBeenCalledWith("compose_address", {
      parts: { street: "1 Example Road", extended: "Flat 2" },
    });
  });

  it("pin by person, row and pin, with the parts only for Use this address", async () => {
    const pin = { lat: 1, lon: 2, precision: "city" as const, country_code: "PT" };
    await pinAddress(3, 9, pin, null);
    expect(invokeMock).toHaveBeenCalledWith("pin_address", {
      id: 3,
      detailId: 9,
      pin,
      parts: null,
    });
    await pinAddress(3, 9, pin, { city: "Lisbon" });
    expect(invokeMock).toHaveBeenLastCalledWith("pin_address", {
      id: 3,
      detailId: 9,
      pin,
      parts: { city: "Lisbon" },
    });
  });

  it("read and save the settings, and the yes", async () => {
    await getPlaceSearch();
    expect(invokeMock).toHaveBeenCalledWith("get_place_search", undefined);
    await setPlaceSearch(false, "https://maps.example.org");
    expect(invokeMock).toHaveBeenCalledWith("set_place_search", {
      on: false,
      service: "https://maps.example.org",
    });
    await setPlaceLookup(true);
    expect(invokeMock).toHaveBeenCalledWith("set_place_lookup", { on: true });
  });
});
