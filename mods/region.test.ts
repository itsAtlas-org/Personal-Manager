// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, expect, it } from "vitest";
import { regionLocale, setRegionLocale } from "../src/kit/lib/region";
import { wearRegion } from "./region";

afterEach(() => setRegionLocale(null));

it("wears PM's region format, and leaves it to the web engine when an older PM sends none", () => {
  wearRegion({ "--pm-region": "en-US" });
  expect(regionLocale()).toBe("en-US");
  wearRegion({});
  expect(regionLocale()).toBeUndefined();
  wearRegion({ "--pm-region": "url(x)" });
  expect(regionLocale()).toBeUndefined();
});
