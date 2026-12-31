// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What an end of a journey is called.

import { expect, it } from "vitest";
import { at } from "../testing";
import { endText } from "./words";

it("names an airport with its town, once", () => {
  expect(endText(at("LGW"))).toBe("London Gatwick (LGW)");
  expect(endText(at("KIX"))).toBe("Osaka Kansai (KIX)");
  expect(endText({ airport: null, town: "Porto", country: "PT" })).toBe("Porto");
});
