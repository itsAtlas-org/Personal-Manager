// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { categoriesOn } from "./outlookCategories";

describe("the categories on an Outlook event", () => {
  it("reads the names PM's copy keeps", () => {
    const event = { event_label_id: 'categories:["Garden","A, \\"B\\""]' };
    expect(categoriesOn(event)).toEqual(["Garden", 'A, "B"']);
  });

  it("takes Google's labels and anything else for none", () => {
    for (const id of [null, undefined, "", "label-1", "categories:", "categories:5"])
      expect(categoriesOn({ event_label_id: id })).toEqual([]);
  });
});
